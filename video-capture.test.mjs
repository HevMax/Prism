import test from "node:test";
import assert from "node:assert/strict";
import { captureVideo } from "./src/video-capture.ts";
test("webcam exige fonte de câmera sem microfone, adapta carga e libera recursos", async () => {
  const originalWorker = globalThis.Worker,
    nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const calls = [],
    messages = [];
  let stopped = 0,
    terminated = 0;
  globalThis.Worker = class {
    constructor() {
      queueMicrotask(() =>
        this.onmessage({
          data: { type: "ready", supported: true, workerProcessor: true },
        }),
      );
    }
    postMessage(value) {
      messages.push(value);
    }
    terminate() {
      terminated++;
    }
  };
  const track = {
    stop() {
      stopped++;
    },
    onended: null,
  };
  const media = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia(options) {
          calls.push(options);
          return media;
        },
        getDisplayMedia() {
          throw Error("webcam must not invoke screen sharing");
        },
      },
    },
  });
  try {
    const socket = new EventTarget();
    socket.readyState = 1;
    let status;
    await captureVideo(
      {},
      socket,
      "1080-60",
      () => {},
      () => {},
      () => {},
      (value) => (status = value),
      "camera",
      3,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].audio, false);
    assert.deepEqual(calls[0].video, {
      width: { ideal: 640 },
      height: { ideal: 360 },
      frameRate: { ideal: 15, max: 15 },
    });
    assert.match(status, /sem microfone/);
    assert.ok(
      messages.some(
        (value) =>
          value.type === "start" &&
          value.width === 640 &&
          value.height === 360 &&
          value.fps === 15,
      ),
    );
    assert.ok(messages.some((value) => value.type === "load" && value.multi));
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "sources", sources: [{}] }),
      }),
    );
    assert.deepEqual(messages.at(-1), { type: "load", multi: false });
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "sources",
          sources: [{}],
          screenCount: 2,
        }),
      }),
    );
    assert.deepEqual(messages.at(-1), { type: "load", multi: true });
    socket.dispatchEvent(new Event("close"));
    assert.equal(stopped, 1);
    assert.equal(terminated, 1);
    const before = messages.length;
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "sources", sources: [{}, {}] }),
      }),
    );
    assert.equal(messages.length, before);
  } finally {
    globalThis.Worker = originalWorker;
    Object.defineProperty(globalThis, "navigator", nav);
  }
});
