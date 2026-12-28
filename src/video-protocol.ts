export const VIDEO_HEADER = 24;
export const MAX_PACKET = 262144;
export function readJpegSize(packet: ArrayBuffer) {
  const bytes = new Uint8Array(packet);
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 255) return null;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || marker === undefined) return null;
    if (marker === 0xd8 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7))
      continue;
    if (offset + 2 > bytes.length) return null;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) return null;
    if (
      [
        0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
        0xcf,
      ].includes(marker)
    ) {
      if (length < 8) return null;
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      return width && height ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}
const MAGIC = 0x50525631; // PRV1, VP8 elementary stream, sem áudio.

export function packVideo(
  chunk: EncodedVideoChunk,
  width: number,
  height: number,
  sequence: number,
) {
  const packet = new ArrayBuffer(VIDEO_HEADER + chunk.byteLength);
  const view = new DataView(packet);
  view.setUint32(0, MAGIC);
  view.setUint8(4, chunk.type === "key" ? 1 : 0);
  view.setUint16(6, width);
  view.setUint16(8, height);
  view.setUint32(12, sequence);
  view.setFloat64(16, chunk.timestamp);
  chunk.copyTo(new Uint8Array(packet, VIDEO_HEADER));
  return packet;
}

export function readVideo(packet: ArrayBuffer) {
  if (packet.byteLength < VIDEO_HEADER + 3 || packet.byteLength > MAX_PACKET)
    return null;
  const view = new DataView(packet);
  if (
    view.getUint32(0) !== MAGIC ||
    view.getUint8(4) > 1 ||
    view.getUint8(5) !== 0 ||
    view.getUint16(10) !== 0
  )
    return null;
  const key = view.getUint8(4) === 1;
  const width = view.getUint16(6),
    height = view.getUint16(8);
  const timestamp = view.getFloat64(16);
  if (
    !width ||
    !height ||
    width > 1920 ||
    height > 1080 ||
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0
  )
    return null;
  const data = new Uint8Array(packet, VIDEO_HEADER);
  if (key !== ((data[0] & 1) === 0)) return null;
  if (
    key &&
    (data.length < 10 ||
      data[3] !== 0x9d ||
      data[4] !== 1 ||
      data[5] !== 0x2a ||
      ((data[6] | (data[7] << 8)) & 0x3fff) !== width ||
      ((data[8] | (data[9] << 8)) & 0x3fff) !== height)
  )
    return null;
  return { key, width, height, timestamp, sequence: view.getUint32(12), data };
}
