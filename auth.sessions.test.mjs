import test from "node:test";
import assert from "node:assert/strict";
import { RoomAccess } from "./worker/room-access.ts";
import { hash } from "./worker/security.ts";

const APP = "1586781611569979615",
  USER = { id: "111111111111111111", name: "Teste local" },
  ROOM = "a".repeat(64);
function fixture(t) {
  let now = 1800000000000,
    members = [USER.id],
    alarm = null;
  const values = new Map(),
    sockets = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      application_id: APP,
      instance_id: "i-test",
      users: members,
      location: { channel_id: "777777777777777777" },
    }),
  );
  const storage = {
    async get(key) {
      return structuredClone(values.get(key));
    },
    async put(key, value) {
      values.set(key, structuredClone(value));
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key);
    },
    async list({ prefix = "" } = {}) {
      return new Map([...values].filter(([key]) => key.startsWith(prefix)));
    },
    async getAlarm() {
      return alarm;
    },
    async setAlarm(value) {
      alarm = value;
    },
    async transaction(callback) {
      return callback(storage);
    },
  };
  const access = new RoomAccess(
    { storage, getWebSockets: () => sockets },
    {
      DISCORD_APP_ID: APP,
      DISCORD_BOT_TOKEN: "test-only",
      PUBLIC_ORIGIN: "https://prism.example",
    },
  );
  const req = (path, data, member) =>
    new Request("https://room" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(member ? { Authorization: `Bearer ${member.token}` } : {}),
      },
      body: JSON.stringify(data ?? {}),
    });
  const login = async () =>
    (
      await access.fetch(
        req("/internal/member", {
          user: USER,
          room: {
            instanceId: "i-test",
            channelId: "777777777777777777",
            guildId: null,
          },
        }),
        ROOM,
      )
    ).json();
  const issue = async (member) =>
    (await access.fetch(req("/ticket", {}, member), ROOM)).json();
  const claim = (value) =>
    access.fetch(req("/claim", { handoff: value }), ROOM);
  const socketReq = (value) =>
    new Request("https://room/ws", {
      headers: { "Sec-WebSocket-Protocol": `prism.v2, ticket.${value}` },
    });
  return {
    values,
    sockets,
    access,
    req,
    login,
    issue,
    claim,
    socketReq,
    advance(ms) {
      now += ms;
    },
    revokeMember() {
      members = [];
    },
    alarm: () => alarm,
  };
}

test("links expiram em um minuto e tickets em trinta segundos", async (t) => {
  const f = fixture(t),
    member = await f.login();
  const launch = await (
    await f.access.fetch(f.req("/handoff", {}, member), ROOM)
  ).json();
  const handoff = new URLSearchParams(new URL(launch.url).hash.slice(1)).get(
    "handoff",
  );
  const { ticket } = await f.issue(member);
  f.advance(30001);
  await assert.rejects(f.access.consumeTicket(f.socketReq(ticket), "watch"), {
    status: 401,
  });
  f.advance(30000);
  await assert.rejects(f.claim(handoff), { status: 401 });
  assert.ok(f.alarm());
});
test("sessão expirada não emite tickets e o alarme encerra o socket", async (t) => {
  const f = fixture(t),
    member = await f.login();
  const closed = [];
  f.sockets.push({
    deserializeAttachment: () => ({
      secure: true,
      role: "watch",
      userId: USER.id,
      sessionHash: "x",
      expiresAt: member.expiresAt,
    }),
    close(code) {
      closed.push(code);
    },
  });
  f.advance(30 * 60 * 1000 + 1);
  await assert.rejects(f.issue(member), { status: 401 });
  await f.access.alarm();
  assert.deepEqual(closed, [4401]);
  assert.equal(
    [...f.values.keys()].filter((key) => key.startsWith("s:")).length,
    0,
  );
});
test("alarme remove quem deixou a Activity sem esperar a sessão expirar", async (t) => {
  const f = fixture(t),
    member = await f.login(),
    closed = [];
  f.sockets.push({
    deserializeAttachment: () => ({
      secure: true,
      userId: USER.id,
      expiresAt: member.expiresAt,
    }),
    close(code) {
      closed.push(code);
    },
  });
  f.revokeMember();
  await f.access.alarm();
  assert.deepEqual(closed, [4401]);
});
test("logout revoga tickets emitidos e tokens ficam armazenados apenas como hash", async (t) => {
  const f = fixture(t),
    member = await f.login();
  const { ticket } = await f.issue(member);
  assert.equal(JSON.stringify([...f.values]).includes(member.token), false);
  assert.equal(JSON.stringify([...f.values]).includes(ticket), false);
  assert.ok(f.values.has("s:" + (await hash(member.token))));
  await f.access.fetch(f.req("/logout", {}, member), ROOM);
  await assert.rejects(f.access.consumeTicket(f.socketReq(ticket), "watch"), {
    status: 401,
  });
});
