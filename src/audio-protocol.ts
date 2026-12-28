export const AUDIO_HEADER = 16;
export const AUDIO_FRAMES = 960;
export const AUDIO_RATE = 48000;
export const AUDIO_BYTES = AUDIO_HEADER + AUDIO_FRAMES * 2 * 2;
export const AUDIO_BATCH_COUNT = 5;
export const AUDIO_BATCH_BYTES = 8 + AUDIO_BATCH_COUNT * AUDIO_BYTES;
export function packAudioBatch(packets: ArrayBuffer[]) {
  if (
    packets.length !== AUDIO_BATCH_COUNT ||
    packets.some((packet) => !readAudio(packet))
  )
    throw new Error("Invalid audio batch");
  const result = new Uint8Array(AUDIO_BATCH_BYTES);
  result.set([80, 82, 66, 49, AUDIO_BATCH_COUNT, 0, 0, 0]);
  packets.forEach((packet, index) =>
    result.set(new Uint8Array(packet), 8 + index * AUDIO_BYTES),
  );
  return result.buffer;
}
export function readAudioBatch(packet: ArrayBuffer) {
  if (packet.byteLength !== AUDIO_BATCH_BYTES) return null;
  const bytes = new Uint8Array(packet);
  if (
    bytes[0] !== 80 ||
    bytes[1] !== 82 ||
    bytes[2] !== 66 ||
    bytes[3] !== 49 ||
    bytes[4] !== AUDIO_BATCH_COUNT ||
    bytes[5] ||
    bytes[6] ||
    bytes[7]
  )
    return null;
  const packets = Array.from({ length: AUDIO_BATCH_COUNT }, (_, index) =>
    packet.slice(8 + index * AUDIO_BYTES, 8 + (index + 1) * AUDIO_BYTES),
  );
  return packets.every((packet) => readAudio(packet)) ? packets : null;
}
export function packAudio(samples: Int16Array, sequence: number) {
  if (samples.length !== AUDIO_FRAMES * 2) throw new Error("Invalid PCM size");
  const packet = new ArrayBuffer(AUDIO_BYTES);
  const view = new DataView(packet);
  view.setUint32(0, 0x50524131); // PRA1, PCM signed 16-bit little endian
  view.setUint32(4, sequence);
  view.setUint16(8, AUDIO_FRAMES);
  view.setUint8(10, 2);
  view.setUint32(12, AUDIO_RATE);
  for (let i = 0; i < samples.length; i++)
    view.setInt16(AUDIO_HEADER + i * 2, samples[i], true);
  return packet;
}
export function readAudio(packet: ArrayBuffer) {
  if (packet.byteLength !== AUDIO_BYTES) return null;
  const view = new DataView(packet);
  if (
    view.getUint32(0) !== 0x50524131 ||
    view.getUint16(8) !== AUDIO_FRAMES ||
    view.getUint8(10) !== 2 ||
    view.getUint8(11) !== 0 ||
    view.getUint32(12) !== AUDIO_RATE
  )
    return null;
  return { sequence: view.getUint32(4), view };
}
