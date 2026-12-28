import test from "node:test";
import assert from "node:assert/strict";
import {
  mediaBudget,
  sixHourEstimate,
  SCREEN_FPS,
  CAMERA_FPS,
  AUDIO_MESSAGES_PER_SECOND,
  MAX_ACTIVE_SOURCES,
  canStartSource,
} from "./src/usage-policy.ts";
test("seis horas de uma tela, três câmeras e áudio cabem na estimativa com margem", () => {
  assert.equal(MAX_ACTIVE_SOURCES, 4);
  const counts = [];
  for (const rate of [
    SCREEN_FPS,
    CAMERA_FPS,
    CAMERA_FPS,
    CAMERA_FPS,
    AUDIO_MESSAGES_PER_SECOND,
  ]) {
    let budget;
    const count = rate * 21600;
    for (let index = 0; index < count; index++) {
      budget = mediaBudget(budget, rate, Math.floor((index * 1000) / rate));
      assert.ok(budget, "fluxo nominal não deve ser interrompido");
    }
    counts.push(count);
  }
  const estimate = sixHourEstimate(12);
  assert.equal(counts.reduce((a, b) => a + b, 0) / 20, 91800);
  assert.equal(estimate.media, 91800);
  assert.equal(estimate.heartbeat, 1152);
  assert.equal(estimate.total, 92952);
  assert.ok(100000 - estimate.total > 7000);
});
test("duas telas excluem webcams e a estimativa de seis horas mantém margem", () => {
  assert.equal(
    canStartSource(["screen", "camera", "camera", "camera"], "screen"),
    true,
  );
  assert.equal(canStartSource(["screen", "screen"], "camera"), false);
  assert.equal(canStartSource(["screen", "screen"], "screen"), false);
  assert.equal(canStartSource(["camera", "camera", "camera"], "camera"), false);
  assert.equal(canStartSource(["screen"], "camera"), true);
  assert.equal(canStartSource(["screen"], "screen"), true);
  const estimate = sixHourEstimate(12, "dual");
  assert.equal(estimate.media, 86400);
  assert.equal(estimate.heartbeat, 1008);
  assert.equal(estimate.total, 87408);
});
test("limite de envio admite rajadas limitadas, mas bloqueia taxa sustentada excessiva", () => {
  for (const rate of [30, 15, 10]) {
    let budget;
    for (let index = 0; index < rate * 2; index++) {
      budget = mediaBudget(budget, rate, 0);
      assert.ok(budget);
    }
    assert.equal(mediaBudget(budget, rate, 0), null);
    budget = mediaBudget(budget, rate, 1000);
    assert.ok(budget);
    for (let index = 1; index < rate; index++) {
      budget = mediaBudget(budget, rate, 1000);
      assert.ok(budget);
    }
    assert.equal(mediaBudget(budget, rate, 1000), null);
  }
});
