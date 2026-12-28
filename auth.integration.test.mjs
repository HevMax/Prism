import test from "node:test";
import assert from "node:assert/strict";
import { packAudio, packAudioBatch } from "./src/audio-protocol.ts";
import { readSource } from "./src/source-protocol.ts";
import { packVideo, readVideo } from "./src/video-protocol.ts";
import {
  Miniflare,
  Response as MFResponse,
  convertV4MiniflareOptions,
} from "miniflare";

const APP = "1586781611569979615",
  ALICE = "111111111111111111",
  BOB = "222222222222222222";
const PUBLIC = "https://prism-live.social-hevm.workers.dev",
  ACTIVITY = `https://${APP}.discordsays.com`;
const TEST_BINDINGS = {
  PHASE2_ENABLED: "true",
  DISCORD_APP_ID: APP,
  PUBLIC_ORIGIN: PUBLIC,
  DISCORD_CLIENT_SECRET: "test-only-secret",
  DISCORD_BOT_TOKEN: "test-only-bot",
};
function runtime(bindings, outboundService) {
  return new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/phase2-test-build/index.js",
      compatibilityDate: "2026-12-27",
      bindings,
      durableObjects: { ROOM: { className: "Relay", useSQLite: true } },
      outboundService,
      telemetry: { enabled: false },
    }),
  );
}
const message = (ws) =>
  new Promise((resolve) =>
    ws.addEventListener("message", (event) => resolve(event.data), {
      once: true,
    }),
  );

test(
  "autorização de sala e abertura do transmissor com Discord simulado",
  { timeout: 30000 },
  async (t) => {
    let alpha = [ALICE, BOB],
      beta = [ALICE];
    const outbound = async (req) => {
      const url = new URL(req.url);
      assert.equal(
        url.hostname,
        "discord.com",
        "o teste não pode acessar serviços externos",
      );
      if (url.pathname === "/api/oauth2/token") {
        const input = new URLSearchParams(await req.text());
        assert.equal(input.get("client_id"), APP);
        assert.equal(input.get("client_secret"), "test-only-secret");
        if (!["alice", "bob", "outsider", "fourth"].includes(input.get("code")))
          return MFResponse.json({}, { status: 400 });
        return MFResponse.json({
          access_token: input.get("code"),
          scope: "identify",
          token_type: "Bearer",
        });
      }
      if (url.pathname === "/api/v10/users/@me") {
        const value = req.headers.get("Authorization");
        return MFResponse.json({
          id:
            value === "Bearer alice"
              ? ALICE
              : value === "Bearer bob"
                ? BOB
                : value === "Bearer fourth"
                  ? "444444444444444444"
                  : "333333333333333333",
          username: value.slice(7),
        });
      }
      if (
        url.pathname.startsWith(`/api/applications/${APP}/activity-instances/`)
      ) {
        assert.equal(req.headers.get("Authorization"), "Bot test-only-bot");
        const id = url.pathname.split("/").at(-1);
        if (!["i-alpha", "i-beta"].includes(id))
          return MFResponse.json({}, { status: 404 });
        return MFResponse.json({
          application_id: APP,
          instance_id: id,
          users: id === "i-alpha" ? alpha : beta,
          location: {
            channel_id:
              id === "i-alpha" ? "777777777777777777" : "888888888888888888",
            guild_id: "999999999999999999",
          },
        });
      }
      throw new Error("Rota Discord inesperada: " + url.pathname);
    };
    const mf = runtime(TEST_BINDINGS, outbound);
    t.after(() => mf.dispose());
    const sockets = [];
    t.after(() =>
      sockets.forEach((ws) => {
        try {
          ws.close();
        } catch {}
      }),
    );
    async function post(path, body = {}, session, cookie, origin = ACTIVITY) {
      return mf.dispatchFetch(PUBLIC + path, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      });
    }
    const login = async (code, instanceId = "i-alpha") => {
      const response = await post("/api/auth/session", { code, instanceId });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const ticket = async (session, sender = false, cookie) => {
      const response = await post(
        `/api/rooms/${session.roomId}/${sender ? "sender/" : ""}ticket`,
        {},
        sender ? undefined : session,
        cookie,
        sender ? PUBLIC : ACTIVITY,
      );
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.json()).ticket;
    };
    const socket = async (roomId, role, value, expected = 101) => {
      const response = await mf.dispatchFetch(
        `${PUBLIC}/ws/rooms/${roomId}/${role}`,
        {
          headers: {
            Upgrade: "websocket",
            Origin: ACTIVITY,
            "Sec-WebSocket-Protocol": `prism.v2, ticket.${value}`,
          },
        },
      );
      assert.equal(response.status, expected);
      if (expected !== 101) return null;
      response.webSocket.accept();
      sockets.push(response.webSocket);
      return response.webSocket;
    };
    let alice, bob, other, cookie, transmitting;
    await t.test(
      "identidade e participação são verificadas no backend",
      async () => {
        assert.equal(
          (
            await post("/api/auth/session", {
              code: "invalid",
              instanceId: "i-alpha",
            })
          ).status,
          401,
        );
        assert.equal(
          (
            await post("/api/auth/session", {
              code: "outsider",
              instanceId: "i-alpha",
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await post("/api/auth/session", {
              code: "alice",
              instanceId: "i-fake",
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await post(
              "/api/auth/session",
              { code: "alice", instanceId: "i-alpha" },
              undefined,
              undefined,
              "https://example.com",
            )
          ).status,
          403,
        );
        alice = await login("alice");
        bob = await login("bob");
        other = await login("alice", "i-beta");
        assert.equal(alice.roomId, bob.roomId);
        assert.notEqual(alice.roomId, other.roomId);
        assert.equal(
          (await post(`/api/rooms/${other.roomId}/status`, {}, alice)).status,
          401,
        );
      },
    );
    await t.test(
      "o link usa fragmento, é de uso único e cria cookie HttpOnly",
      async () => {
        const launch = await post(
          `/api/rooms/${alice.roomId}/handoff`,
          {},
          alice,
        );
        const { url } = await launch.json();
        const link = new URL(url);
        assert.equal(link.origin, PUBLIC);
        assert.equal(link.search, "?transmitir");
        const params = new URLSearchParams(link.hash.slice(1));
        const claims = await Promise.all(
          [1, 2].map(() =>
            post(
              `/api/rooms/${alice.roomId}/claim`,
              { handoff: params.get("handoff") },
              undefined,
              undefined,
              PUBLIC,
            ),
          ),
        );
        assert.deepEqual(claims.map((r) => r.status).sort(), [200, 401]);
        const accepted = claims.find((r) => r.status === 200);
        assert.equal((await accepted.clone().json()).token, undefined);
        const header = accepted.headers.get("Set-Cookie");
        assert.match(header, /HttpOnly/);
        assert.match(header, /Secure/);
        assert.match(header, /SameSite=Strict/);
        cookie = header.split(";")[0];
        assert.equal(
          (
            await post(
              `/api/rooms/${alice.roomId}/sender/status`,
              {},
              undefined,
              cookie,
              PUBLIC,
            )
          ).status,
          200,
        );
      },
    );
    await t.test(
      "tickets são de uso único e restritos à sala e ao papel",
      async () => {
        const watching = await ticket(bob);
        await socket(bob.roomId, "send", watching, 401);
        const viewer = await socket(bob.roomId, "watch", watching);
        await socket(bob.roomId, "watch", watching, 401);
        const pending = message(viewer);
        viewer.send("ping");
        assert.equal(await pending, "pong");
        await socket(other.roomId, "watch", await ticket(alice), 401);
        const malformed = await mf.dispatchFetch(
          `${PUBLIC}/ws/rooms/${alice.roomId}/watch`,
          { headers: { Upgrade: "websocket", Origin: ACTIVITY } },
        );
        assert.equal(malformed.status, 401);
        const legacy = await mf.dispatchFetch(
          `${PUBLIC}/ws/ABCDEF123456/watch`,
          { headers: { Upgrade: "websocket" } },
        );
        assert.equal(legacy.status, 401);
      },
    );
    await t.test(
      "vídeo autorizado chega à sala e não vaza para outra",
      async () => {
        const sender = await socket(
          alice.roomId,
          "send",
          await ticket(alice, true, cookie),
        );
        transmitting = sender;
        await socket(
          alice.roomId,
          "send",
          await ticket(alice, true, cookie),
          409,
        );
        const a = await socket(alice.roomId, "watch", await ticket(alice));
        const b = await socket(bob.roomId, "watch", await ticket(bob));
        const isolated = await socket(
          other.roomId,
          "watch",
          await ticket(other),
        );
        let leaked = false;
        isolated.addEventListener("message", () => {
          leaked = true;
        });
        const received = Promise.all([message(a), message(b)]);
        const data = Uint8Array.from([255, 216, 1, 255, 217]);
        sender.send(data);
        for (const frame of await received)
          assert.deepEqual(new Uint8Array(frame), data);
        const collectAudio = (ws) =>
          new Promise((resolve) => {
            let count = 0;
            const listener = (event) => {
              assert.deepEqual(new Uint8Array(event.data), new Uint8Array(pcm));
              if (++count === 50) {
                ws.removeEventListener("message", listener);
                resolve();
              }
            };
            ws.addEventListener("message", listener);
          });
        const pcm = packAudio(new Int16Array(1920), 0);
        const audioReceived = Promise.all([collectAudio(a), collectAudio(b)]);
        for (let i = 0; i < 10; i++)
          sender.send(packAudioBatch(Array(5).fill(pcm)));
        await audioReceived;
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(leaked, false);
        const closed = new Promise((resolve) =>
          a.addEventListener("close", (e) => resolve(e.code), { once: true }),
        );
        a.send(pcm);
        assert.equal(await closed, 1008);
      },
    );
    await t.test(
      "limite de doze espectadores também se aplica às salas autenticadas",
      async () => {
        for (let i = 0; i < 10; i++)
          await socket(alice.roomId, "watch", await ticket(alice));
        await socket(alice.roomId, "watch", await ticket(alice), 409);
      },
    );
    await t.test(
      "saída da Activity impede novos tickets e resgates",
      async () => {
        const existing = await ticket(bob);
        alpha = [ALICE];
        assert.equal(
          (await post(`/api/rooms/${bob.roomId}/ticket`, {}, bob)).status,
          403,
        );
        await socket(bob.roomId, "watch", existing, 403);
        assert.equal(
          (await post(`/api/rooms/${bob.roomId}/logout`, {}, bob)).status,
          200,
        );
        alpha = [ALICE, BOB];
        assert.equal(
          (await post(`/api/rooms/${bob.roomId}/status`, {}, bob)).status,
          401,
        );
      },
    );
    await t.test(
      "sair do hub também encerra o transmissor vinculado",
      async () => {
        const closed = new Promise((resolve) =>
          transmitting.addEventListener(
            "close",
            (event) => resolve(event.code),
            { once: true },
          ),
        );
        assert.equal(
          (await post(`/api/rooms/${alice.roomId}/logout`, {}, alice)).status,
          200,
        );
        assert.equal(await closed, 4401);
        assert.equal(
          (
            await post(
              `/api/rooms/${alice.roomId}/sender/status`,
              {},
              undefined,
              cookie,
              PUBLIC,
            )
          ).status,
          401,
        );
      },
    );
    await t.test(
      "uma tela e três webcams, isolamento, slots e revogação",
      async () => {
        alpha = [ALICE, BOB, "333333333333333333", "444444444444444444"];
        const members = await Promise.all([
          login("alice"),
          login("bob"),
          login("outsider"),
          login("fourth"),
        ]);
        const observed = new Map();
        async function openV3(member, role, kind = "screen", expected = 101) {
          let cookie;
          if (role === "send") {
            const launch = await (
              await post(`/api/rooms/${member.roomId}/handoff`, {}, member)
            ).json();
            const params = new URLSearchParams(
              new URL(launch.url).hash.slice(1),
            );
            const claim = await post(
              `/api/rooms/${member.roomId}/claim`,
              { handoff: params.get("handoff"), kind },
              undefined,
              undefined,
              PUBLIC,
            );
            assert.equal(claim.status, 200);
            cookie = claim.headers.get("Set-Cookie").split(";")[0];
            assert.ok(
              cookie.startsWith(
                `__Host-prism-${member.roomId}${kind === "camera" ? "-camera" : ""}=`,
              ),
            );
          }
          const ticketResponse = await post(
            `/api/rooms/${member.roomId}/${role === "send" ? "sender/" : ""}ticket`,
            { version: 3, kind },
            role === "watch" ? member : undefined,
            cookie,
            role === "send" ? PUBLIC : ACTIVITY,
          );
          assert.equal(ticketResponse.status, 200);
          const value = await ticketResponse.json();
          const result = await mf.dispatchFetch(
            `${PUBLIC}/ws/rooms/${member.roomId}/${role}`,
            {
              headers: {
                Origin: ACTIVITY,
                Upgrade: "websocket",
                "Sec-WebSocket-Protocol": `prism.v3, ticket.${value.ticket}`,
              },
            },
          );
          assert.equal(result.status, expected);
          if (expected !== 101) return;
          assert.equal(
            result.headers.get("Sec-WebSocket-Protocol"),
            "prism.v3",
          );
          const ws = result.webSocket,
            events = [];
          ws.addEventListener("message", (event) => events.push(event.data));
          observed.set(ws, events);
          ws.accept();
          sockets.push(ws);
          return ws;
        }
        const watch = await openV3(members[0], "watch");
        const outside = await openV3(other, "watch");
        const sending = [];
        for (const index of [0, 1, 2])
          sending.push(await openV3(members[index], "send", "camera"));
        await openV3(members[3], "send", "camera", 409);
        sending.push(await openV3(members[0], "send", "screen"));
        await new Promise((resolve) => setTimeout(resolve, 30));
        for (let i = 0; i < 4; i++)
          sending[i].send(Uint8Array.from([255, 216, i, 255, 217]));
        await new Promise((resolve) => setTimeout(resolve, 40));
        const roster = observed
          .get(watch)
          .filter((value) => typeof value === "string")
          .map((value) => JSON.parse(value))
          .at(-1).sources;
        assert.equal(roster.length, 4);
        assert.equal(new Set(roster.map((s) => s.slot)).size, 4);
        assert.equal(new Set(roster.map((s) => s.id)).size, 4);
        assert.equal(roster.filter((s) => s.kind === "camera").length, 3);
        await openV3(members[1], "send", "camera", 409);
        await new Promise((resolve) => setTimeout(resolve, 40));
        const packets = observed
          .get(watch)
          .filter((value) => typeof value !== "string")
          .map((packet) => readSource(packet));
        assert.equal(packets.length, 4);
        for (let i = 0; i < 4; i++)
          assert.deepEqual(
            new Uint8Array(packets[i].payload),
            Uint8Array.from([255, 216, packets[i].slot - 1, 255, 217]),
          );
        assert.equal(
          observed.get(outside).filter((value) => typeof value !== "string")
            .length,
          0,
        );
        const closed = new Promise((resolve) =>
          sending[0].addEventListener("close", (event) => resolve(event.code), {
            once: true,
          }),
        );
        sending[0].send(packAudio(new Int16Array(1920), 0));
        assert.equal(await closed, 1008);
        await new Promise((resolve) => setTimeout(resolve, 30));
        await openV3(members[1], "send", "camera", 409);
        const replacement = await openV3(members[0], "send", "camera");
        replacement.send(Uint8Array.from([255, 216, 5, 255, 217]));
        await new Promise((resolve) => setTimeout(resolve, 30));
        const nextRoster = observed
          .get(watch)
          .filter((value) => typeof value === "string")
          .map((value) => JSON.parse(value))
          .at(-1).sources;
        const replaced = nextRoster.find(
          (s) => s.userId === ALICE && s.kind === "camera",
        );
        const previousCamera = roster.find(
          (source) => source.userId === ALICE && source.kind === "camera",
        );
        assert.equal(replaced.slot, previousCamera.slot);
        assert.notEqual(replaced.id, previousCamera.id);
        const revoked = [sending[3], replacement].map(
          (ws) =>
            new Promise((resolve) =>
              ws.addEventListener("close", (event) => resolve(event.code), {
                once: true,
              }),
            ),
        );
        assert.equal(
          (await post(`/api/rooms/${members[0].roomId}/logout`, {}, members[0]))
            .status,
          200,
        );
        assert.deepEqual(await Promise.all(revoked), [4401, 4401]);
        const newCamera = await openV3(members[3], "send", "camera");
        const newScreen = await openV3(members[3], "send", "screen");
        const dualWatch = await openV3(members[3], "watch");
        const camerasClosed = [sending[1], sending[2], newCamera].map(
          (ws) =>
            new Promise((resolve) =>
              ws.addEventListener("close", (event) => resolve(event.code), {
                once: true,
              }),
            ),
        );
        const secondScreen = await openV3(members[1], "send", "screen");
        assert.deepEqual(await Promise.all(camerasClosed), [4003, 4003, 4003]);
        await openV3(members[2], "send", "screen", 409);
        await openV3(members[3], "send", "camera", 409);
        function video(width, height, sequence) {
          const bytes = Uint8Array.from([
            0,
            0,
            0,
            0x9d,
            1,
            0x2a,
            width & 255,
            width >> 8,
            height & 255,
            height >> 8,
          ]);
          return packVideo(
            {
              type: "key",
              timestamp: sequence * 33334,
              byteLength: bytes.length,
              copyTo: (target) => target.set(bytes),
            },
            width,
            height,
            sequence,
          );
        }
        newScreen.send(video(1920, 1080, 0));
        secondScreen.send(video(1920, 1080, 0));
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(
          observed.get(dualWatch).filter((value) => typeof value !== "string")
            .length,
          0,
          "1080p não deve atravessar o Relay no modo duas telas",
        );
        newScreen.send(video(1280, 720, 1));
        secondScreen.send(video(1280, 720, 1));
        await new Promise((resolve) => setTimeout(resolve, 40));
        const dualPackets = observed
          .get(dualWatch)
          .filter((value) => typeof value !== "string")
          .map((value) => readSource(value));
        assert.equal(dualPackets.length, 2);
        assert.equal(new Set(dualPackets.map((value) => value.slot)).size, 2);
        for (const packet of dualPackets)
          assert.deepEqual(
            [readVideo(packet.payload).width, readVideo(packet.payload).height],
            [1280, 720],
          );
        const dualStatus = JSON.parse(
          observed
            .get(dualWatch)
            .filter((value) => typeof value === "string")
            .at(-1),
        );
        assert.equal(dualStatus.screenCount, 2);
        assert.equal(dualStatus.cameraCount, 0);
        secondScreen.close();
        await new Promise((resolve) => setTimeout(resolve, 40));
        const cameraAfterScreen = await openV3(members[2], "send", "camera");
        const exceeded = new Promise((resolve) =>
          newScreen.addEventListener("close", (event) => resolve(event.code), {
            once: true,
          }),
        );
        const batch = packAudioBatch(
          Array.from({ length: 5 }, () => packAudio(new Int16Array(1920), 0)),
        );
        for (let i = 0; i < 21; i++) newScreen.send(batch);
        assert.equal(await exceeded, 1008);
        cameraAfterScreen.close();
        dualWatch.close();
      },
    );
  },
);

test("Fase 2 sem secrets falha fechada", { timeout: 15000 }, async (t) => {
  const mf = runtime({ ...TEST_BINDINGS, DISCORD_BOT_TOKEN: "" }, () => {
    throw new Error("Discord não deveria ser chamado");
  });
  t.after(() => mf.dispose());
  const response = await mf.dispatchFetch(PUBLIC + "/api/config");
  assert.equal((await response.json()).configured, false);
  const login = await mf.dispatchFetch(PUBLIC + "/api/auth/session", {
    method: "POST",
    headers: { Origin: ACTIVITY, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(login.status, 503);
});
