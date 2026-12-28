import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import {
  packAudio,
  readAudio,
  AUDIO_BYTES,
  packAudioBatch,
  readAudioBatch,
  AUDIO_BATCH_BYTES,
} from "./src/audio-protocol.ts";
import { captureAudio, displayAudioOptions, audioPlayer } from "./src/audio.ts";

test("captura usa só tracks fornecidas, descarta sob backpressure e libera tudo ao fechar", async () => {
  const originals = {
    AudioContext: globalThis.AudioContext,
    AudioWorkletNode: globalThis.AudioWorkletNode,
    MediaStream: globalThis.MediaStream,
  };
  const track = new EventTarget();
  let stopped = 0,
    closed = 0,
    node,
    sourceTracks;
  track.stop = () => stopped++;
  globalThis.MediaStream = class {
    constructor(tracks) {
      this.tracks = tracks;
    }
  };
  globalThis.AudioContext = class {
    sampleRate = 48000;
    state = "running";
    destination = {};
    audioWorklet = {
      addModule: async (url) => assert.equal(url, "/audio-worklet.js"),
    };
    resume = async () => {};
    close = async () => {
      closed++;
    };
    createMediaStreamSource(media) {
      sourceTracks = media.tracks;
      return { connect: (value) => value, disconnect() {} };
    }
    createGain() {
      return { gain: {}, connect() {} };
    }
  };
  globalThis.AudioWorkletNode = class {
    port = { onmessage: null, postMessage() {} };
    constructor() {
      node = this;
    }
    connect(value) {
      return value;
    }
    disconnect() {}
  };
  try {
    const socket = new EventTarget(),
      sent = [];
    socket.readyState = 1;
    socket.bufferedAmount = 0;
    socket.send = (value) => sent.push(value);
    const stop = captureAudio(
      {
        getAudioTracks: () => [track],
        getVideoTracks: () => [
          { getSettings: () => ({ displaySurface: "browser" }) },
        ],
      },
      socket,
      () => {},
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(sourceTracks, [track]);
    for (let i = 0; i < 4; i++)
      node.port.onmessage({ data: new Int16Array(1920).buffer });
    assert.equal(sent.length, 0);
    node.port.onmessage({ data: new Int16Array(1920).buffer });
    assert.equal(sent.length, 1);
    assert.equal(readAudioBatch(sent[0]).length, 5);
    socket.bufferedAmount = 100000;
    node.port.onmessage({ data: new Int16Array(1920).buffer });
    assert.equal(sent.length, 1);
    socket.dispatchEvent(new Event("close"));
    stop();
    assert.equal(stopped, 1);
    assert.equal(closed, 1);
    assert.equal(node.port.onmessage, null);
  } finally {
    Object.assign(globalThis, originals);
  }
});

test("lotes de 100 ms preservam cinco blocos PCM e recusam corrupção", () => {
  const packets = Array.from({ length: 5 }, (_, sequence) =>
    packAudio(new Int16Array(1920).fill(sequence), sequence),
  );
  const batch = packAudioBatch(packets);
  assert.equal(batch.byteLength, AUDIO_BATCH_BYTES);
  assert.deepEqual(readAudioBatch(batch), packets);
  assert.throws(() => packAudioBatch(packets.slice(1)));
  assert.equal(readAudioBatch(batch.slice(0, -1)), null);
  for (const offset of [0, 4, 5, 6, 7, 8, 8 + AUDIO_BYTES]) {
    const bad = batch.slice(0);
    new Uint8Array(bad)[offset] ^= 1;
    assert.equal(readAudioBatch(bad), null);
  }
});

test("PCM estéreo preserva extremos e rejeita formatos e tamanhos inválidos", () => {
  const samples = new Int16Array(1920);
  samples[0] = -32768;
  samples[1] = 32767;
  const packet = packAudio(samples, 42),
    parsed = readAudio(packet);
  assert.equal(parsed.sequence, 42);
  assert.equal(parsed.view.getInt16(16, true), -32768);
  assert.equal(parsed.view.getInt16(18, true), 32767);
  assert.equal(packet.byteLength, AUDIO_BYTES);
  assert.equal(readAudio(packet.slice(0, -1)), null);
  assert.equal(readAudio(new ArrayBuffer(AUDIO_BYTES + 1)), null);
  for (const offset of [0, 8, 10, 11, 12]) {
    const bad = packet.slice(0);
    new Uint8Array(bad)[offset] ^= 1;
    assert.equal(readAudio(bad), null);
  }
  assert.throws(() => packAudio(new Int16Array(1), 0));
});

test("worklet preserva canais, limita amostras e não acumula mensagens sem crédito", async () => {
  let Processor;
  const messages = [];
  class Base {
    port = { onmessage: null, postMessage: (data) => messages.push(data) };
  }
  vm.runInNewContext(await readFile("public/audio-worklet.js", "utf8"), {
    AudioWorkletProcessor: Base,
    registerProcessor: (_, value) => {
      Processor = value;
    },
  });
  const node = new Processor();
  const left = new Float32Array(960).fill(-2),
    right = new Float32Array(960).fill(2);
  for (let i = 0; i < 10; i++) node.process([[left, right]]);
  assert.equal(messages.length, 2);
  assert.equal(new Int16Array(messages[0])[0], -32768);
  assert.equal(new Int16Array(messages[0])[1], 32767);
  node.port.onmessage();
  node.process([[left]]);
  assert.equal(messages.length, 3);
  assert.equal(new Int16Array(messages[2])[1], -32768);
});

test("áudio de janela ou tela é encerrado; captura solicita exclusão do sistema", () => {
  const options = displayAudioOptions(true);
  assert.equal(options.systemAudio, "exclude");
  assert.equal(options.windowAudio, "exclude");
  let stopped = 0,
    message;
  captureAudio(
    {
      getVideoTracks: () => [
        { getSettings: () => ({ displaySurface: "monitor" }) },
      ],
      getAudioTracks: () => [{ stop: () => stopped++ }],
    },
    {},
    (value) => {
      message = value;
    },
  );
  assert.equal(stopped, 1);
  assert.match(message, /Sem áudio/);
  captureAudio(
    {
      getVideoTracks: () => [
        { getSettings: () => ({ displaySurface: "browser" }) },
      ],
      getAudioTracks: () => [],
    },
    {},
    (value) => {
      message = value;
    },
  );
  assert.match(message, /Compartilhar áudio da aba/);
});

test("reprodução exige clique, controla volume, limita buffer e encerra fontes", async () => {
  const original = globalThis.AudioContext;
  let context,
    starts = 0,
    stops = 0;
  globalThis.AudioContext = class {
    state = "suspended";
    currentTime = 0;
    destination = {};
    gains = [];
    constructor() {
      context = this;
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
    createGain() {
      const gain = { gain: { value: 1 }, connect() {} };
      this.gains.push(gain);
      return gain;
    }
    createBuffer() {
      return { getChannelData: () => new Float32Array(960) };
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start() {
          starts++;
        },
        stop() {
          stops++;
        },
      };
    }
  };
  try {
    const player = audioPlayer(),
      packet = packAudio(new Int16Array(1920), 0);
    player.receive(packet);
    assert.equal(starts, 0);
    await player.enable();
    player.volume(0.3);
    assert.equal(context.gains[0].gain.value, 0.3);
    for (let i = 0; i < 15; i++) player.receive(packet);
    assert.ok(stops > 0, "backlog is discarded");
    const before = starts;
    player.mute();
    player.receive(packet);
    assert.equal(starts, before);
    player.close();
    assert.equal(context.state, "closed");
  } finally {
    globalThis.AudioContext = original;
  }
});
