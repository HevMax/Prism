import test from "node:test";
import assert from "node:assert/strict";
import { packSource, readSource } from "./src/source-protocol.ts";
test("identifica cinco fontes sem alterar o conteúdo original", () => {
  for (let slot = 1; slot <= 5; slot++) {
    const payload = Uint8Array.from([255, 216, slot, 255, 217]).buffer;
    const result = readSource(packSource(slot, payload));
    assert.equal(result.slot, slot);
    assert.deepEqual(result.payload, payload);
  }
});
test("rejeita identificadores, cabeçalhos e tamanhos inválidos", () => {
  const payload = new ArrayBuffer(1),
    packet = packSource(1, payload);
  for (const slot of [0, 6, 1.5, NaN])
    assert.throws(() => packSource(slot, payload));
  assert.throws(() => packSource(1, new ArrayBuffer(262145)));
  assert.equal(readSource(new ArrayBuffer(262153)), null);
  assert.equal(readSource(packet.slice(0, 8)), null);
  for (const offset of [0, 1, 2, 3, 5, 6, 7]) {
    const broken = packet.slice(0);
    new Uint8Array(broken)[offset] ^= 1;
    assert.equal(readSource(broken), null);
  }
});
