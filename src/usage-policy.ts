import type { SourceKind } from "./source-protocol.ts";
export const MAX_SCREEN_SOURCES = 2;
export const MAX_CAMERA_SOURCES = 3;
export const MAX_ACTIVE_SOURCES = 4;
export function canStartSource(kinds: SourceKind[], next: SourceKind) {
  const screens = kinds.filter((kind) => kind === "screen").length;
  const cameras = kinds.filter((kind) => kind === "camera").length;
  return next === "screen"
    ? screens < MAX_SCREEN_SOURCES
    : screens < 2 && cameras < MAX_CAMERA_SOURCES;
}
export const SCREEN_FPS = 30;
export const CAMERA_FPS = 15;
export const AUDIO_MESSAGES_PER_SECOND = 10;
export const HEARTBEAT_MS = 15000;
export type MediaBudget = { tokens: number; clock: number };
// Allow network bursts without increasing the sustained message rate.
export function mediaBudget(
  previous: MediaBudget | undefined,
  rate: number,
  now: number,
): MediaBudget | null {
  const available = Math.min(
    rate * 2,
    (previous?.tokens ?? rate * 2) +
      (Math.max(0, now - (previous?.clock ?? now)) * rate) / 1000,
  );
  if (available < 1) return null;
  return { tokens: available - 1, clock: now };
}
export function sixHourEstimate(
  viewers = 12,
  mode: "webcams" | "dual" = "webcams",
) {
  const seconds = 6 * 60 * 60;
  const screens = mode === "dual" ? 2 : 1;
  const cameras = mode === "dual" ? 0 : MAX_CAMERA_SOURCES;
  const media =
    ((screens * SCREEN_FPS +
      cameras * CAMERA_FPS +
      screens * AUDIO_MESSAGES_PER_SECOND) *
      seconds) /
    20;
  const heartbeat =
    (Math.ceil((seconds * 1000) / HEARTBEAT_MS) *
      (viewers + screens + cameras)) /
    20;
  return { media, heartbeat, total: media + heartbeat };
}
