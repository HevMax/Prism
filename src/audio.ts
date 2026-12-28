import {
  AUDIO_FRAMES,
  AUDIO_HEADER,
  AUDIO_RATE,
  packAudio,
  readAudio,
  packAudioBatch,
  AUDIO_BATCH_COUNT,
} from "./audio-protocol.ts";

// Screen/system audio is excluded; only a browser tab may supply audio.
export function displayAudioOptions(
  video: boolean | MediaTrackConstraints,
): DisplayMediaStreamOptions {
  return {
    video,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
    systemAudio: "exclude",
    windowAudio: "exclude",
    selfBrowserSurface: "exclude",
  } as DisplayMediaStreamOptions;
}

export function captureAudio(
  media: MediaStream,
  socket: WebSocket,
  status: (message: string) => void,
) {
  const tracks = media.getAudioTracks();
  if (media.getVideoTracks()[0]?.getSettings().displaySurface !== "browser") {
    tracks.forEach((track) => track.stop());
    status("Sem áudio: escolha uma aba para compartilhar apenas o som dela.");
    return () => {};
  }
  if (!tracks.length) {
    status(
      "Sem áudio: marque Compartilhar áudio da aba no seletor do navegador.",
    );
    return () => {};
  }
  let context: AudioContext | undefined,
    source: MediaStreamAudioSourceNode | undefined,
    node: AudioWorkletNode | undefined;
  let stopped = false,
    sequence = 0;
  let batch: ArrayBuffer[] = [];
  const stop = () => {
    if (stopped) return;
    stopped = true;
    batch = [];
    source?.disconnect();
    node?.disconnect();
    if (node) node.port.onmessage = null;
    tracks.forEach((track) => {
      track.removeEventListener("ended", ended);
      track.stop();
    });
    void context?.close().catch(() => {});
    socket.removeEventListener("close", stop);
  };
  const ended = () => {
    stop();
    status("O áudio da aba foi encerrado.");
  };
  tracks.forEach((track) => track.addEventListener("ended", ended));
  socket.addEventListener("close", stop, { once: true });
  void (async () => {
    try {
      context = new AudioContext({
        sampleRate: AUDIO_RATE,
        latencyHint: "interactive",
      });
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Audio suspended")), 3000),
        ),
      ]);
      await context.audioWorklet.addModule("/audio-worklet.js");
      if (stopped || socket.readyState !== 1) {
        stop();
        return;
      }
      if (context.sampleRate !== AUDIO_RATE || context.state !== "running")
        throw new Error("Audio context unavailable");
      source = context.createMediaStreamSource(new MediaStream(tracks));
      node = new AudioWorkletNode(context, "prism-pcm");
      const silent = context.createGain();
      silent.gain.value = 0;
      source.connect(node).connect(silent).connect(context.destination);
      node.port.onmessage = ({ data }) => {
        if (stopped) return;
        if (socket.readyState === 1 && socket.bufferedAmount < 65536) {
          batch.push(packAudio(new Int16Array(data), sequence++));
          if (batch.length === AUDIO_BATCH_COUNT) {
            socket.send(packAudioBatch(batch));
            batch = [];
          }
        } else batch = [];
        node?.port.postMessage("credit");
      };
      status("Áudio da aba ativo · sem microfone.");
    } catch {
      stop();
      status(
        "Não foi possível capturar o áudio. O vídeo continua; tente compartilhar uma aba no Chrome/Edge.",
      );
    }
  })();
  return stop;
}

export function audioPlayer() {
  let context: AudioContext | undefined, gain: GainNode | undefined;
  let next = 0,
    enabled = false,
    volume = 1;
  const sources = new Set<AudioBufferSourceNode>();
  const clear = () => {
    for (const source of sources) {
      source.onended = null;
      source.stop();
    }
    sources.clear();
    next = 0;
  };
  return {
    async enable() {
      context ??= new AudioContext({ latencyHint: "interactive" });
      if (!gain) {
        gain = context.createGain();
        gain.connect(context.destination);
      }
      await context.resume();
      enabled = context.state === "running";
      gain.gain.value = volume;
      if (!enabled) throw new Error("Clique novamente para ativar o som.");
    },
    volume(value: number) {
      volume = Math.max(0, Math.min(1, value));
      if (gain) gain.gain.value = volume;
    },
    mute() {
      enabled = false;
      clear();
    },
    reset() {
      clear();
    },
    receive(packet: ArrayBuffer) {
      const audio = readAudio(packet);
      if (!audio || !enabled || context?.state !== "running" || !gain) return;
      // Bounded live buffer: discard old audio instead of accumulating latency.
      const now = context.currentTime;
      if (next > now + 0.25) {
        clear();
        return;
      }
      const buffer = context.createBuffer(2, AUDIO_FRAMES, AUDIO_RATE);
      for (let channel = 0; channel < 2; channel++) {
        const output = buffer.getChannelData(channel);
        for (let i = 0; i < AUDIO_FRAMES; i++)
          output[i] =
            audio.view.getInt16(AUDIO_HEADER + (i * 2 + channel) * 2, true) /
            32768;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      sources.add(source);
      source.onended = () => {
        sources.delete(source);
        source.disconnect();
      };
      next = Math.max(next, now + 0.04);
      source.start(next);
      next += AUDIO_FRAMES / AUDIO_RATE;
    },
    close() {
      enabled = false;
      clear();
      void context?.close().catch(() => {});
      context = undefined;
      gain = undefined;
    },
  };
}
