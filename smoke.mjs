import WebSocket from "ws";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { packVideo } from "./src/video-protocol.ts";
const room = randomBytes(6).toString("hex").toUpperCase();
const sockets = [];
const base = process.env.PRISM_TEST_ORIGIN || "http://127.0.0.1:8787";
const timeout = setTimeout(() => {
  throw Error("timeout");
}, 15000);
async function open(role, code = room) {
  const socket = new WebSocket(
    base.replace(/^http/, "ws") + "/ws/" + code + "/" + role,
  );
  sockets.push(socket);
  await once(socket, "open");
  return socket;
}
try {
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const html = await page.text();
  const asset = html.match(/src="(\/assets\/[^\"]+\.js)"/);
  assert.ok(asset, "o Worker deve servir o frontend compilado");
  const script = await fetch(base + asset[1]);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);
  const synthetic = await fetch(base + "/teste.html");
  assert.equal(synthetic.status, 200);
  assert.match(await synthetic.text(), /Teste sintético/);
  assert.equal((await fetch(base + "/ws/invalid/watch")).status, 404);
  assert.equal((await fetch(base + "/ws/" + room + "/watch")).status, 426);
  const s = await open("send"),
    a = await open("watch"),
    b = await open("watch"),
    other = await open("watch", "000000000000");
  other.on("message", () => assert.fail("vazamento"));
  await assert.rejects(open("send"), /409/);
  for (let i = 0; i < 10; i++) await open("watch");
  await assert.rejects(open("watch"), /409/);
  a.send("ping");
  assert.equal(String((await once(a, "message"))[0]), "pong");
  for (let i = 0; i < 10; i++) {
    const packet = Buffer.from([255, 216, i, 255, 217]);
    const received = Promise.all([once(a, "message"), once(b, "message")]);
    s.send(packet);
    for (const [data] of await received) assert.deepEqual(data, packet);
    await new Promise((done) => setTimeout(done, 200));
  }
  a.send(Buffer.from([255, 216, 255, 217]));
  assert.equal((await once(a, "close"))[0], 1008);
  s.send(Buffer.alloc(262145));
  assert.equal((await once(s, "close"))[0], 1008);
  const invalidRoom = randomBytes(6).toString("hex").toUpperCase();
  const invalid = await open("send", invalidRoom);
  const rejected = once(invalid, "close");
  invalid.send(Buffer.from([1, 2, 3, 4]));
  assert.equal((await rejected)[0], 1008);
  const videoRoom = randomBytes(6).toString("hex").toUpperCase();
  const videoSender = await open("send", videoRoom);
  const videoA = await open("watch", videoRoom),
    videoB = await open("watch", videoRoom);
  for (let i = 0; i < 30; i++) {
    const bytes =
      i === 0
        ? Uint8Array.from([0, 0, 0, 0x9d, 1, 0x2a, 0x80, 0x07, 0x38, 0x04])
        : Uint8Array.from([1, 0, 0]);
    const packet = packVideo(
      {
        type: i === 0 ? "key" : "delta",
        timestamp: i * 33333,
        byteLength: bytes.length,
        copyTo: (target) => target.set(bytes),
      },
      1920,
      1080,
      i,
    );
    const received = Promise.all([
      once(videoA, "message"),
      once(videoB, "message"),
    ]);
    videoSender.send(packet);
    for (const [data] of await received)
      assert.deepEqual(data, Buffer.from(packet));
    await new Promise((done) => setTimeout(done, 33));
  }
  const limited = once(videoSender, "close");
  const burstBytes = Uint8Array.from([1, 0, 0]);
  for (let i = 0; i < 80; i++) {
    videoSender.send(
      packVideo(
        {
          type: "delta",
          timestamp: 2000000 + i,
          byteLength: 3,
          copyTo: (target) => target.set(burstBytes),
        },
        1920,
        1080,
        30 + i,
      ),
    );
  }
  assert.equal((await limited)[0], 1008);
  console.log(
    "PASS • assets, HTTP, RTT, exclusividade, limite 12, isolamento, JPEG e 30 pacotes VP8 para dois espectadores, rejeições",
  );
} finally {
  clearTimeout(timeout);
  for (const socket of sockets) {
    if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
  }
}
