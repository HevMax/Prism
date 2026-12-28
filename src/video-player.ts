import { readVideo } from "./video-protocol";

export function videoPlayer(
  canvas: HTMLCanvasElement,
  displayed: (width: number, height: number) => void,
  failed: () => void,
) {
  let decoder: VideoDecoder | undefined;
  let sequence = -1,
    waiting = true,
    format = "",
    closed = false;
  const reset = () => {
    waiting = true;
    if (decoder?.state === "closed") decoder = undefined;
    else decoder?.reset();
    format = "";
  };
  return {
    receive(packet: ArrayBuffer) {
      if (closed) return;
      const frame = readVideo(packet);
      if (!frame) {
        failed();
        return;
      }
      if (typeof VideoDecoder === "undefined") {
        failed();
        return;
      }
      if (!decoder)
        decoder = new VideoDecoder({
          output(image) {
            try {
              if (closed) return;
              if (canvas.width !== image.displayWidth)
                canvas.width = image.displayWidth;
              if (canvas.height !== image.displayHeight)
                canvas.height = image.displayHeight;
              canvas.getContext("2d")!.drawImage(image, 0, 0);
              displayed(image.displayWidth, image.displayHeight);
            } finally {
              image.close();
            }
          },
          error: () => {
            reset();
          },
        });
      if (frame.sequence !== sequence + 1 || decoder.decodeQueueSize >= 12)
        reset();
      sequence = frame.sequence;
      if (waiting && !frame.key) return;
      if (frame.key) {
        const next = `${frame.width}x${frame.height}`;
        if (waiting || next !== format) {
          decoder.reset();
          decoder.configure({
            codec: "vp8",
            codedWidth: frame.width,
            codedHeight: frame.height,
            optimizeForLatency: true,
          });
          format = next;
        }
        waiting = false;
      }
      try {
        decoder.decode(
          new EncodedVideoChunk({
            type: frame.key ? "key" : "delta",
            timestamp: frame.timestamp,
            data: frame.data,
          }),
        );
      } catch {
        reset();
      }
    },
    close() {
      closed = true;
      if (decoder?.state !== "closed") decoder?.close();
    },
  };
}
