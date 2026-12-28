import { captureAudio, displayAudioOptions } from "./audio.ts";
const MAX_FRAME_BYTES = 262144;

export async function encodeFrame(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
) {
  for (const width of [1280, 960, 640]) {
    const scale = Math.min(
      1,
      width / video.videoWidth,
      (width * 9) / 16 / video.videoHeight,
    );
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext("2d")!;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.82, 0.64, 0.46]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality),
      );
      if (!blob) return null;
      if (blob.size <= MAX_FRAME_BYTES) return blob;
    }
  }
  return null;
}

export async function capture(
  canvas: HTMLCanvasElement,
  socket: WebSocket,
  frame: () => void,
  audioStatus?: (message: string) => void,
) {
  const media = await navigator.mediaDevices.getDisplayMedia(
    audioStatus ? displayAudioOptions(true) : { video: true, audio: false },
  );
  let stopAudio: (() => void) | undefined;
  const video = document.createElement("video");
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopAudio?.();
    clearInterval(timer);
    media.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    video.pause();
    video.srcObject = null;
    socket.removeEventListener("close", stop);
  };
  if (socket.readyState !== 1) {
    stop();
    return;
  }
  video.muted = true;
  video.playsInline = true;
  video.srcObject = media;
  media.getVideoTracks()[0].onended = () => {
    stop();
    socket.close();
  };
  socket.addEventListener("close", stop, { once: true });
  if (audioStatus) stopAudio = captureAudio(media, socket, audioStatus);
  try {
    await video.play();
  } catch (e) {
    stop();
    throw e;
  }
  if (stopped || socket.readyState !== 1) {
    stop();
    return;
  }
  let busy = false;
  timer = setInterval(async () => {
    if (
      socket.readyState !== 1 ||
      busy ||
      socket.bufferedAmount ||
      !video.videoWidth ||
      stopped
    )
      return;
    busy = true;
    try {
      const blob = await encodeFrame(canvas, video);
      if (
        blob &&
        !stopped &&
        socket.readyState === 1 &&
        !socket.bufferedAmount
      ) {
        socket.send(blob);
        frame();
      }
    } catch {
      stop();
      socket.close(4002, "Erro de imagem");
    } finally {
      busy = false;
    }
  }, 200);
}
