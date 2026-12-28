export type SourceKind = "screen" | "camera";
export type SourceInfo = {
  id: string;
  slot: number;
  userId: string;
  name: string;
  kind: SourceKind;
};
export const MAX_SOURCES = 5;
export function packSource(slot: number, payload: ArrayBuffer) {
  if (
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > MAX_SOURCES ||
    payload.byteLength > 262144
  )
    throw new Error("Invalid source packet");
  const packet = new Uint8Array(payload.byteLength + 8);
  packet.set([80, 82, 83, 49, slot, 0, 0, 0]);
  packet.set(new Uint8Array(payload), 8);
  return packet.buffer;
}
export function sourceSlot(packet: ArrayBuffer) {
  if (packet.byteLength < 9 || packet.byteLength > 262152) return 0;
  const bytes = new Uint8Array(packet);
  if (
    bytes[0] !== 80 ||
    bytes[1] !== 82 ||
    bytes[2] !== 83 ||
    bytes[3] !== 49 ||
    bytes[4] < 1 ||
    bytes[4] > MAX_SOURCES ||
    bytes[5] ||
    bytes[6] ||
    bytes[7]
  )
    return 0;
  return bytes[4];
}
export function readSource(packet: ArrayBuffer, expectedSlot?: number) {
  const slot = sourceSlot(packet);
  if (!slot || (expectedSlot !== undefined && expectedSlot !== slot))
    return null;
  return { slot, payload: packet.slice(8) };
}
