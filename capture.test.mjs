import test from "node:test";
import assert from "node:assert/strict";
import { capture, encodeFrame } from "./src/capture.ts";

function canvasFixture(sizes = [100000]) {
  const attempts = [];
  const context = { drawImage() {} };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    toBlob(callback, type, quality) {
      attempts.push({ width: this.width, height: this.height, type, quality });
      const size = sizes[Math.min(attempts.length - 1, sizes.length - 1)];
      callback(size === null ? null : { size });
    },
  };
  return { canvas, attempts };
}

test("quadro 1080p vira 720p e mantém a melhor qualidade se couber", async () => {
  const { canvas, attempts } = canvasFixture();
  assert.equal(
    (await encodeFrame(canvas, { videoWidth: 1920, videoHeight: 1080 })).size,
    100000,
  );
  assert.deepEqual(attempts, [
    { width: 1280, height: 720, type: "image/jpeg", quality: 0.82 },
  ]);
});

test("não amplia fonte pequena e preserva proporção de fonte vertical", async () => {
  const small = canvasFixture();
  await encodeFrame(small.canvas, { videoWidth: 640, videoHeight: 360 });
  assert.deepEqual([small.canvas.width, small.canvas.height], [640, 360]);
  const portrait = canvasFixture();
  await encodeFrame(portrait.canvas, { videoWidth: 1080, videoHeight: 1920 });
  assert.deepEqual([portrait.canvas.width, portrait.canvas.height], [405, 720]);
});

test("reduz compressão e resolução até respeitar 256 KiB", async () => {
  const { canvas, attempts } = canvasFixture([300000, 290000, 280000, 262144]);
  const result = await encodeFrame(canvas, {
    videoWidth: 1920,
    videoHeight: 1080,
  });
  assert.equal(result.size, 262144);
  assert.equal(attempts.length, 4);
  assert.deepEqual([canvas.width, canvas.height], [960, 540]);
});

test("descarta quadro que não cabe ou que não pode ser codificado", async () => {
  for (const sizes of [[300000], [null]]) {
    const { canvas, attempts } = canvasFixture(sizes);
    assert.equal(
      await encodeFrame(canvas, { videoWidth: 1920, videoHeight: 1080 }),
      null,
    );
    assert.ok(attempts.length <= 9);
  }
});

function captureFixture(t, { playError = false } = {}) {
  const previousNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );
  const previousDocument = Object.getOwnPropertyDescriptor(
    globalThis,
    "document",
  );
  let tick;
  let stopped = 0;
  let cleared = 0;
  let frames = 0;
  let options;
  const track = {
    onended: null,
    stop() {
      stopped++;
    },
  };
  const video = {
    videoWidth: 1920,
    videoHeight: 1080,
    srcObject: null,
    async play() {
      if (playError) throw new Error("play failed");
    },
    pause() {},
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        async getDisplayMedia(value) {
          options = value;
          return { getTracks: () => [track], getVideoTracks: () => [track] };
        },
      },
    },
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { createElement: () => video },
  });
  t.after(() => {
    for (const [name, descriptor] of [
      ["navigator", previousNavigator],
      ["document", previousDocument],
    ]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  t.mock.method(globalThis, "setInterval", (callback, interval) => {
    assert.equal(interval, 200);
    tick = callback;
    return 123;
  });
  t.mock.method(globalThis, "clearInterval", () => {
    cleared++;
  });
  const socket = new EventTarget();
  Object.assign(socket, {
    readyState: 1,
    bufferedAmount: 0,
    sent: [],
    send(blob) {
      this.sent.push(blob);
    },
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    },
  });
  const fixture = canvasFixture();
  return {
    ...fixture,
    socket,
    video,
    track,
    start: () =>
      capture(fixture.canvas, socket, () => {
        frames++;
      }),
    tick: () => tick(),
    stats: () => ({ stopped, cleared, frames, options }),
  };
}

test("mantém 5 FPS alvo sem áudio, respeita backpressure e encerra captura", async (t) => {
  const f = captureFixture(t);
  await f.start();
  assert.equal(f.stats().options.audio, false);
  f.socket.bufferedAmount = 1;
  await f.tick();
  assert.equal(f.socket.sent.length, 0);
  f.socket.bufferedAmount = 0;
  await f.tick();
  assert.equal(f.socket.sent.length, 1);
  assert.equal(f.stats().frames, 1);
  f.socket.close();
  assert.equal(f.stats().stopped, 1);
  assert.equal(f.stats().cleared, 1);
  assert.equal(f.video.srcObject, null);
  await f.tick();
  assert.equal(f.socket.sent.length, 1);
});

test("não envia codificação pendente depois de fechar a conexão", async (t) => {
  const f = captureFixture(t);
  await f.start();
  let finish;
  f.canvas.toBlob = (callback) => {
    finish = callback;
  };
  const pending = f.tick();
  await f.tick();
  f.socket.close();
  finish({ size: 1000 });
  await pending;
  assert.equal(f.socket.sent.length, 0);
  assert.equal(f.stats().frames, 0);
});

test("libera a captura se o vídeo falhar ao iniciar", async (t) => {
  const f = captureFixture(t, { playError: true });
  await assert.rejects(f.start(), /play failed/);
  assert.equal(f.stats().stopped, 1);
  assert.equal(f.video.srcObject, null);
});

test("encerrar compartilhamento pelo navegador também fecha o socket", async (t) => {
  const f = captureFixture(t);
  await f.start();
  f.track.onended();
  assert.equal(f.socket.readyState, 3);
  assert.equal(f.stats().stopped, 1);
  assert.equal(f.video.srcObject, null);
});
