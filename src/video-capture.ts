import { captureAudio, displayAudioOptions } from "./audio.ts";
import type { SourceKind } from "./source-protocol.ts";
import { CAMERA_FPS, SCREEN_FPS } from "./usage-policy.ts";
export type VideoProfile = "1080-30" | "720-30" | "1080-60" | "jpeg";

export function transferVideoSource(
  track: MediaStreamTrack,
  workerProcessor: boolean,
) {
  if (workerProcessor)
    return { source: { track }, transfer: [track as unknown as Transferable] };
  const Processor = (
    globalThis as unknown as {
      MediaStreamTrackProcessor?: new (options: {
        track: MediaStreamTrack;
      }) => { readable: ReadableStream<VideoFrame> };
    }
  ).MediaStreamTrackProcessor;
  if (!Processor)
    throw new Error(
      "Captura de quadros indisponível. Use Chrome/Edge atual ou modo JPEG.",
    );
  const stream = new Processor({ track }).readable;
  return { source: { stream }, transfer: [stream as unknown as Transferable] };
}

export async function captureVideo(
  canvas: HTMLCanvasElement,
  socket: WebSocket,
  profile: VideoProfile,
  frame: () => void,
  format: (value: string) => void,
  failed: (message: string) => void,
  audioStatus?: (message: string) => void,
  kind: SourceKind = "screen",
  sourceCount = 1,
  screenCount = 0,
) {
  const engine = new Worker(
    new URL("./video-encoder.worker.ts", import.meta.url),
    { type: "module" },
  );
  let media: MediaStream | undefined;
  let stopped = false;
  let stopAudio: (() => void) | undefined;
  const load = ({ data }: MessageEvent) => {
    if (typeof data !== "string") return;
    try {
      const message = JSON.parse(data);
      if (message.type === "sources") {
        sourceCount = message.sources.length;
        screenCount = message.screenCount ?? 0;
        if (!stopped)
          engine.postMessage({
            type: "load",
            multi: sourceCount > 1 || screenCount >= 2,
          });
      }
    } catch {
      /* Ignore non-control packets. */
    }
  };
  socket.addEventListener("message", load);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    socket.removeEventListener("message", load);
    stopAudio?.();
    engine.terminate();
    media?.getTracks().forEach((track) => track.stop());
    socket.removeEventListener("close", stop);
  };
  socket.addEventListener("close", stop, { once: true });
  try {
    const workerProcessor = await new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("O encoder não iniciou.")),
        5000,
      );
      engine.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("Não foi possível carregar o encoder."));
      };
      engine.onmessage = ({ data }) => {
        if (data.type !== "ready") return;
        clearTimeout(timeout);
        if (data.supported) resolve(data.workerProcessor);
        else
          reject(
            new Error("Use Chrome/Edge atual ou selecione JPEG compatível."),
          );
      };
    });
    if (stopped || socket.readyState !== 1) {
      stop();
      return;
    }
    const fps = kind === "camera" ? CAMERA_FPS : SCREEN_FPS;
    const width = kind === "camera" ? 640 : profile === "720-30" ? 1280 : 1920;
    const height = kind === "camera" ? 360 : profile === "720-30" ? 720 : 1080;
    const video = {
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: fps, max: fps },
    };
    media =
      kind === "camera"
        ? await navigator.mediaDevices.getUserMedia({ video, audio: false })
        : await navigator.mediaDevices.getDisplayMedia(
            audioStatus ? displayAudioOptions(video) : { video, audio: false },
          );
    if (stopped || socket.readyState !== 1) {
      media.getTracks().forEach((track) => track.stop());
      stop();
      return;
    }
    const track = media.getVideoTracks()[0];
    if (audioStatus && kind === "screen")
      stopAudio = captureAudio(media, socket, audioStatus);
    else if (audioStatus) audioStatus("Webcam ativa · sem microfone.");
    track.onended = () => {
      stop();
      socket.close();
    };
    engine.onerror = () => {
      stop();
      failed("Falha no encoder de vídeo.");
      socket.close(4002);
    };
    engine.onmessage = ({ data }) => {
      if (stopped) return;
      if (data.type === "packet") {
        const sent = socket.readyState === 1 && socket.bufferedAmount < 262144;
        if (sent) {
          socket.send(data.packet);
          frame();
        }
        engine.postMessage({ type: "credit", sent });
      } else if (data.type === "format") {
        // O preview local é dispensado para não copiar e desenhar cada quadro duas vezes.
        canvas.width = 1;
        format(`${data.width} × ${data.height} · VP8 · alvo ${data.fps} FPS`);
      } else if (data.type === "error") {
        stop();
        failed(data.message);
        socket.close(4002);
      } else if (data.type === "ended") {
        stop();
        socket.close();
      }
    };
    const transfer = transferVideoSource(track, workerProcessor);
    engine.postMessage({
      type: "load",
      multi: sourceCount > 1 || screenCount >= 2,
    });
    engine.postMessage(
      { type: "start", ...transfer.source, width, height, fps },
      transfer.transfer,
    );
  } catch (error) {
    stop();
    throw error;
  }
}
