import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile, readdir } from "node:fs/promises";
test("worker compilado limita a 30 FPS e adapta 1080p para 720p com várias fontes", async () => {
  const file = (await readdir("dist/assets")).find(
    (name) => name.startsWith("video-encoder.worker-") && name.endsWith(".js"),
  );
  assert.ok(file, "execute npm run build antes do teste");
  const configs = [],
    events = [];
  let pending,
    closed = 0;
  const reader = {
    read: () => new Promise((resolve) => (pending = resolve)),
    cancel: async () => {
      pending?.({ done: true });
    },
  };
  class Encoder {
    static async isConfigSupported() {
      return { supported: true };
    }
    state = "unconfigured";
    encodeQueueSize = 0;
    configure(value) {
      configs.push(value);
      this.state = "configured";
    }
    encode() {}
    async flush() {}
    close() {
      this.state = "closed";
    }
  }
  const scope = {
    VideoEncoder: Encoder,
    OffscreenCanvas: class {
      getContext() {
        return { drawImage() {} };
      }
    },
    VideoFrame: class {
      close() {}
    },
    postMessage: (value) => events.push(value),
  };
  vm.createContext(scope);
  vm.runInContext(await readFile("dist/assets/" + file, "utf8"), scope);
  scope.onmessage({
    data: {
      type: "start",
      stream: { getReader: () => reader },
      width: 1920,
      height: 1080,
      fps: 60,
    },
  });
  const feed = async (timestamp) => {
    assert.ok(pending);
    pending({
      value: {
        timestamp,
        displayWidth: 1920,
        displayHeight: 1080,
        close() {
          closed++;
        },
      },
      done: false,
    });
    await new Promise((resolve) => setImmediate(resolve));
  };
  await feed(10000);
  assert.equal(configs.at(-1).width, 1920);
  assert.equal(configs.at(-1).framerate, 30);
  scope.onmessage({ data: { type: "load", multi: true } });
  await feed(50000);
  assert.equal(configs.at(-1).width, 1280);
  assert.equal(configs.at(-1).height, 720);
  assert.equal(configs.at(-1).framerate, 30);
  assert.equal(configs.at(-1).bitrate, 2200000);
  scope.onmessage({ data: { type: "load", multi: false } });
  await feed(90000);
  assert.equal(configs.at(-1).width, 1920);
  assert.equal(configs.at(-1).framerate, 30);
  scope.onmessage({ data: { type: "stop" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 3);
  assert.equal(events.filter((value) => value.type === "error").length, 0);
});
