import test from "node:test";
import assert from "node:assert/strict";
import {
  packVideo,
  readVideo,
  MAX_PACKET,
  VIDEO_HEADER,
  readJpegSize,
} from "./src/video-protocol.ts";

test("lê dimensões JPEG para limitar duas telas e rejeita segmentos inválidos", () => {
  const jpeg = (width, height) =>
    Uint8Array.from([
      255,
      216,
      255,
      224,
      0,
      2,
      255,
      192,
      0,
      8,
      8,
      height >> 8,
      height & 255,
      width >> 8,
      width & 255,
      1,
      255,
      217,
    ]).buffer;
  assert.deepEqual(readJpegSize(jpeg(1280, 720)), { width: 1280, height: 720 });
  assert.deepEqual(readJpegSize(jpeg(1920, 1080)), {
    width: 1920,
    height: 1080,
  });
  assert.equal(readJpegSize(jpeg(0, 720)), null);
  assert.equal(readJpegSize(jpeg(1280, 720).slice(0, 12)), null);
  const bad = jpeg(1280, 720);
  new Uint8Array(bad)[5] = 0;
  assert.equal(readJpegSize(bad), null);
  assert.equal(
    readJpegSize(Uint8Array.from([255, 216, 255, 217]).buffer),
    null,
  );
});

function chunk(key = true, size = 12) {
  const data = new Uint8Array(size);
  if (key) {
    data.set([0, 0, 0, 0x9d, 1, 0x2a, 0x80, 0x07, 0x38, 0x04]);
  } else data[0] = 1;
  return {
    type: key ? "key" : "delta",
    timestamp: 1234567,
    byteLength: data.length,
    copyTo(target) {
      target.set(data);
    },
  };
}
test("VP8 preserva timestamp, sequência, tipo e resolução 1080p", () => {
  for (const key of [true, false]) {
    const frame = readVideo(packVideo(chunk(key), 1920, 1080, 42));
    assert.ok(frame);
    assert.equal(frame.key, key);
    assert.equal(frame.sequence, 42);
    assert.equal(frame.timestamp, 1234567);
    assert.equal(frame.width, 1920);
    assert.equal(frame.height, 1080);
  }
});
test("limite de 256 KiB inclui o cabeçalho", () => {
  assert.ok(
    readVideo(packVideo(chunk(true, MAX_PACKET - VIDEO_HEADER), 1920, 1080, 0)),
  );
  assert.equal(
    readVideo(
      packVideo(chunk(true, MAX_PACKET - VIDEO_HEADER + 1), 1920, 1080, 0),
    ),
    null,
  );
});
test("rejeita truncamento, flags, timestamp e dimensões inválidos", () => {
  const valid = packVideo(chunk(), 1920, 1080, 0);
  assert.equal(readVideo(valid.slice(0, 27)), null);
  for (const mutate of [
    (v) => v.setUint8(0, 0),
    (v) => v.setUint8(4, 2),
    (v) => v.setUint8(5, 1),
    (v) => v.setUint16(6, 4096),
    (v) => v.setUint16(8, 0),
    (v) => v.setFloat64(16, NaN),
    (v) => v.setFloat64(16, -1),
    (v) => v.setUint8(VIDEO_HEADER + 3, 0),
    (v) => v.setUint16(10, 1),
  ]) {
    const bad = valid.slice(0);
    mutate(new DataView(bad));
    assert.equal(readVideo(bad), null);
  }
});
