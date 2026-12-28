import { MAX_PACKET, packVideo, VIDEO_HEADER } from "./video-protocol";
import { SCREEN_FPS } from "./usage-policy";

type Processor = new (options: { track: MediaStreamTrack }) => {
  readable: ReadableStream<VideoFrame>;
};
const scope = globalThis as unknown as {
  MediaStreamTrackProcessor?: Processor;
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let encoder: VideoEncoder | undefined;
let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
let running = false,
  pending = 0,
  needKey = true,
  sequence = 0;
let outputKey = true;
let multiple = false;
const fail = (error: unknown) => {
  running = false;
  scope.postMessage({ type: "error", message: String(error) });
};
scope.onmessage = ({ data }) => {
  if (data.type === "load") {
    multiple = !!data.multi;
  } else if (data.type === "credit") {
    pending = Math.max(0, pending - 1);
    if (!data.sent) {
      needKey = true;
      outputKey = true;
    }
  } else if (data.type === "stop") {
    running = false;
    void reader?.cancel();
    if (encoder?.state !== "closed") encoder?.close();
  } else if (data.type === "start") {
    void start(
      data.track,
      data.stream,
      data.width,
      data.height,
      data.fps,
    ).catch(fail);
  }
};

async function start(
  track: MediaStreamTrack | undefined,
  stream: ReadableStream<VideoFrame> | undefined,
  maxWidth: number,
  maxHeight: number,
  fps: number,
) {
  if (typeof VideoEncoder === "undefined")
    throw new Error(
      "Captura VP8 indisponível neste navegador. Use Chrome/Edge atual ou modo JPEG.",
    );
  const frames =
    stream ??
    (track && scope.MediaStreamTrackProcessor
      ? new scope.MediaStreamTrackProcessor({ track }).readable
      : undefined);
  if (!frames) throw new Error("Fonte de vídeo indisponível.");
  reader = frames.getReader();
  let width = 0,
    height = 0,
    clock = -1,
    budget = 2,
    lastKey = -Infinity;
  let sizeScale = 1,
    quality = "";
  running = true;
  const surface = new OffscreenCanvas(1, 1);
  const context = surface.getContext("2d", { alpha: false })!;
  encoder = new VideoEncoder({
    error: fail,
    output(chunk) {
      if (!running) return;
      if (pending >= 2 || chunk.byteLength + VIDEO_HEADER > MAX_PACKET) {
        if (chunk.byteLength + VIDEO_HEADER > MAX_PACKET)
          sizeScale = Math.max(1 / 3, sizeScale * 0.85);
        needKey = true;
        outputKey = true;
        return;
      }
      if (outputKey && chunk.type !== "key") return;
      outputKey = false;
      const packet = packVideo(chunk, width, height, sequence++);
      pending++;
      scope.postMessage({ type: "packet", packet }, [packet]);
    },
  });
  scope.postMessage({ type: "started" });
  try {
    while (running) {
      const { value: input, done } = await reader.read();
      if (done || !input) break;
      try {
        const timestamp = input.timestamp;
        const effectiveFps = Math.min(SCREEN_FPS, fps);
        if (clock < 0) clock = timestamp;
        budget = Math.min(
          2,
          budget + (Math.max(0, timestamp - clock) * effectiveFps) / 1000000,
        );
        clock = timestamp;
        if (
          !running ||
          budget < 1 ||
          encoder.encodeQueueSize >= 2 ||
          pending >= 2
        )
          continue;
        const scale = Math.min(
          1,
          ((multiple ? Math.min(1280, maxWidth) : maxWidth) * sizeScale) /
            input.displayWidth,
          ((multiple ? Math.min(720, maxHeight) : maxHeight) * sizeScale) /
            input.displayHeight,
        );
        const nextWidth = Math.max(
          2,
          Math.floor((input.displayWidth * scale) / 2) * 2,
        );
        const nextHeight = Math.max(
          2,
          Math.floor((input.displayHeight * scale) / 2) * 2,
        );
        const nextQuality = `${nextWidth}/${nextHeight}/${effectiveFps}/${multiple}`;
        if (quality !== nextQuality) {
          // Drena antes de mudar as dimensões usadas no cabeçalho dos pacotes.
          if (encoder.state === "configured") await encoder.flush();
          width = nextWidth;
          height = nextHeight;
          quality = nextQuality;
          const config: VideoEncoderConfig = {
            codec: "vp8",
            width,
            height,
            bitrate:
              width * height <= 640 * 360
                ? 600000
                : width * height > 1280 * 720
                  ? 6000000
                  : multiple
                    ? 2200000
                    : 3500000,
            framerate: effectiveFps,
            latencyMode: "realtime",
            bitrateMode: "variable",
          };
          if (!(await VideoEncoder.isConfigSupported(config)).supported)
            throw new Error("Encoder VP8 indisponível para esta resolução.");
          encoder.configure(config);
          surface.width = width;
          surface.height = height;
          needKey = true;
          outputKey = true;
          scope.postMessage({
            type: "format",
            width,
            height,
            fps: effectiveFps,
          });
        }
        const keyFrame = needKey || timestamp - lastKey >= 1000000;
        if (input.displayWidth === width && input.displayHeight === height) {
          encoder.encode(input, { keyFrame });
        } else {
          context.drawImage(input, 0, 0, width, height);
          const frame = new VideoFrame(surface, { timestamp });
          try {
            encoder.encode(frame, { keyFrame });
          } finally {
            frame.close();
          }
        }
        if (keyFrame) {
          lastKey = timestamp;
          needKey = false;
        }
        budget--;
      } finally {
        input.close();
      }
    }
  } finally {
    track?.stop();
    await reader.cancel().catch(() => {});
    if (encoder.state !== "closed") encoder.close();
    if (running) scope.postMessage({ type: "ended" });
  }
}
scope.postMessage({
  type: "ready",
  supported: typeof VideoEncoder !== "undefined",
  workerProcessor: !!scope.MediaStreamTrackProcessor,
});
