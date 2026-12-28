import { DurableObject } from "cloudflare:workers";
import { readVideo, readJpegSize } from "../src/video-protocol";
import { readAudio, readAudioBatch } from "../src/audio-protocol";
import {
  MAX_ACTIVE_SOURCES,
  MAX_SCREEN_SOURCES,
  MAX_CAMERA_SOURCES,
  SCREEN_FPS,
  CAMERA_FPS,
  AUDIO_MESSAGES_PER_SECOND,
  mediaBudget,
  canStartSource,
} from "../src/usage-policy";
import { MAX_SOURCES, packSource } from "../src/source-protocol";
import { failure, gateway } from "./gateway";
import { RoomAccess, type SocketAccess } from "./room-access";
import {
  checkOrigin,
  configured,
  enabled,
  HttpError,
  type AuthEnv,
} from "./security";
type Env = AuthEnv & { ROOM: DurableObjectNamespace<Relay> };
export default {
  async fetch(req: Request, env: Env) {
    try {
      const api = await gateway(req, env);
      if (api) return api;
      const secure = new URL(req.url).pathname.match(
        /^\/ws\/rooms\/([a-f0-9]{64})\/(send|watch)$/,
      );
      if (secure) {
        if (!enabled(env) || !configured(env))
          throw new HttpError(503, "Sala autenticada indisponível.");
        checkOrigin(req, env);
        if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
          return new Response(null, { status: 426 });
        return env.ROOM.get(env.ROOM.idFromName("secure:" + secure[1])).fetch(
          req,
        );
      }
      const match = new URL(req.url).pathname.match(
        /^\/ws\/([A-F0-9]{12})\/(send|watch)$/,
      );
      if (!match) return new Response("Rota inexistente", { status: 404 });
      if (enabled(env))
        throw new HttpError(401, "Entre pelo PRISM na Activity do Discord.");
      if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, { status: 426 });
      return env.ROOM.get(env.ROOM.idFromName(match[1])).fetch(req);
    } catch (error) {
      return failure(error);
    }
  },
};
export class Relay extends DurableObject<Env> {
  private access: RoomAccess;
  sources() {
    return this.ctx
      .getWebSockets()
      .filter((ws) => ws.readyState === 1)
      .map((ws) => ws.deserializeAttachment() as SocketAccess | null)
      .filter(
        (value): value is SocketAccess =>
          !!value?.secure &&
          value.role === "send" &&
          value.expiresAt > Date.now(),
      );
  }
  roster() {
    const sources = this.sources()
      .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
      .filter((s) => s.slot && s.started)
      .map((s) => ({
        id: s.sourceId,
        slot: s.slot,
        userId: s.userId,
        name: s.name,
        kind: s.sourceKind,
      }));
    const occupied = this.sources();
    const screenCount = occupied.filter(
      (source) => (source.sourceKind ?? "screen") === "screen",
    ).length;
    const cameraCount = occupied.length - screenCount;
    const message = JSON.stringify({
      type: "sources",
      sources,
      screenCount,
      cameraCount,
    });
    for (const ws of this.ctx.getWebSockets())
      if (ws.readyState === 1 && ws.deserializeAttachment()?.multiplex)
        ws.send(message);
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.access = new RoomAccess(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    // Apply the new room limits to connections surviving a code update.
    let screens = 0,
      cameras = 0;
    const dual =
      this.sources().filter(
        (source) => (source.sourceKind ?? "screen") === "screen",
      ).length >= 2;
    for (const ws of this.ctx
      .getWebSockets()
      .filter((socket) => socket.readyState === 1)
      .sort(
        (a, b) =>
          (a.deserializeAttachment()?.slot ?? 0) -
          (b.deserializeAttachment()?.slot ?? 0),
      )) {
      const source = ws.deserializeAttachment() as SocketAccess | null;
      if (!source?.secure || source.role !== "send") continue;
      if (
        source.sourceKind === "camera"
          ? dual || ++cameras > MAX_CAMERA_SOURCES
          : ++screens > MAX_SCREEN_SOURCES
      )
        ws.close(
          1008,
          "Limite: uma tela e três webcams, ou duas telas sem webcam",
        );
    }
  }
  async fetch(req: Request) {
    try {
      const url = new URL(req.url);
      if (url.hostname === "room")
        return await this.access.fetch(req, req.headers.get("X-Prism-Room")!);
      const secure = /^\/ws\/rooms\/[a-f0-9]{64}\/(send|watch)$/.test(
        url.pathname,
      );
      const role = new URL(req.url).pathname.split("/").pop()!;
      const access = secure
        ? await this.access.consumeTicket(req, role as "send" | "watch")
        : null;
      if (access && role === "send") {
        const current = this.sources();
        if (
          current.some(
            (source) =>
              source.userId === access.userId &&
              (source.sourceKind ?? "screen") === access.sourceKind,
          )
        )
          return new Response(null, { status: 409 });
        if (
          !canStartSource(
            current.map((source) => source.sourceKind ?? "screen"),
            access.sourceKind ?? "screen",
          )
        )
          return new Response(null, { status: 409 });
        if (
          access.sourceKind === "screen" &&
          current.some((source) => (source.sourceKind ?? "screen") === "screen")
        ) {
          for (const socket of this.ctx.getWebSockets()) {
            const source =
              socket.deserializeAttachment() as SocketAccess | null;
            if (
              source?.secure &&
              source.role === "send" &&
              source.sourceKind === "camera"
            )
              socket.close(4003, "Duas telas: webcams encerradas");
          }
        }
      }
      const connected = secure
        ? this.ctx
            .getWebSockets()
            .filter(
              (ws) =>
                ws.readyState === 1 &&
                ws.deserializeAttachment()?.role === role,
            )
        : this.ctx.getWebSockets(role);
      if (
        connected.length >=
        (role === "send" && secure
          ? MAX_ACTIVE_SOURCES
          : role === "send"
            ? 1
            : 12)
      )
        return new Response(null, { status: 409 });
      if (access && role === "send") {
        if (
          this.sources().some(
            (s) =>
              s.userId === access.userId &&
              (s.sourceKind ?? "screen") === access.sourceKind,
          )
        )
          return new Response(null, { status: 409 });
        const used = new Set(this.sources().map((s) => s.slot));
        access.slot = Array.from({ length: MAX_SOURCES }, (_, i) => i + 1).find(
          (slot) => !used.has(slot),
        );
        access.sourceId = crypto.randomUUID();
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, secure ? ["secure"] : [role]);
      if (access) server.serializeAttachment(access);
      if (secure) this.roster();
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: secure
          ? {
              "Sec-WebSocket-Protocol": access?.multiplex
                ? "prism.v3"
                : "prism.v2",
            }
          : {},
      });
    } catch (error) {
      return failure(error);
    }
  }
  webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const access = ws.deserializeAttachment() as SocketAccess | null;
    if (
      (enabled(this.env) && !access?.secure) ||
      (access?.secure && access.expiresAt <= Date.now())
    )
      return ws.close(4401, "Entre novamente pela Activity");
    if (data === "ping") {
      ws.send("pong");
      return;
    }
    if (
      typeof data === "string" ||
      (access?.secure
        ? access.role !== "send"
        : !this.ctx.getTags(ws).includes("send"))
    )
      return ws.close(1008, "protocolo");
    const bytes = new Uint8Array(data);
    const video = readVideo(data);
    const audio = readAudio(data);
    const batch = readAudioBatch(data);
    const isAudio = !!audio || !!batch;
    if (isAudio && access?.sourceKind === "camera")
      return ws.close(1008, "Webcam sem áudio");
    const jpeg =
      bytes[0] === 255 &&
      bytes[1] === 216 &&
      bytes.at(-2) === 255 &&
      bytes.at(-1) === 217;
    if (bytes.length > 262144 || (!video && !jpeg && !isAudio))
      return ws.close(1008, "Quadro inválido");
    const now = Date.now();
    const previous = ws.deserializeAttachment();
    const state = {
      ...previous,
      last: previous?.last ?? 0,
      window: previous?.window ?? now,
      frames: previous?.frames ?? 0,
      audioFrames: previous?.audioFrames ?? 0,
      started: previous?.started || !isAudio,
    };
    if (access?.secure) {
      const key = isAudio ? "audioBudget" : "videoBudget";
      const rate = isAudio
        ? AUDIO_MESSAGES_PER_SECOND
        : access.sourceKind === "camera"
          ? CAMERA_FPS
          : SCREEN_FPS;
      const budget = mediaBudget(previous?.[key], rate, now);
      if (!budget)
        return ws.close(1008, "Limite de envio: atualize o transmissor");
      state[key] = budget;
    }
    if (
      access?.secure &&
      access.role === "send" &&
      access.sourceKind !== "camera" &&
      !isAudio &&
      this.sources().filter(
        (source) => (source.sourceKind ?? "screen") === "screen",
      ).length >= 2
    ) {
      const dimensions = video ?? readJpegSize(data);
      if (!dimensions || dimensions.width > 1280 || dimensions.height > 720) {
        state.started = !!previous?.started;
        ws.serializeAttachment(state);
        return;
      }
    }
    if (jpeg && now - state.last < 120) return;
    if (now - state.window >= 1000) {
      state.window = now;
      state.frames = 0;
      state.audioFrames = 0;
    }
    // Tolera pequenos lotes de rede sem impor 120 ms entre quadros VP8.
    if (isAudio) {
      if (++state.audioFrames > 65)
        return ws.close(1008, "Frequência de áudio excessiva");
    } else {
      if (++state.frames > 75) return ws.close(1008, "Frequência excessiva");
      state.last = now;
    }
    ws.serializeAttachment(state);
    if (!previous?.started && !isAudio && access?.secure) this.roster();
    const viewers = access?.secure
      ? this.ctx
          .getWebSockets()
          .filter((viewer) => viewer.deserializeAttachment()?.role === "watch")
      : this.ctx.getWebSockets("watch");
    const primary = this.sources()
      .filter((source) => source.started)
      .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))[0];
    const payloads = batch ?? [data];
    const wrapped = access?.slot
      ? payloads.map((payload) => packSource(access.slot!, payload))
      : payloads;
    for (const viewer of viewers) {
      if (viewer.readyState !== 1) continue;
      const watching = viewer.deserializeAttachment() as SocketAccess | null;
      if (watching?.multiplex)
        for (const payload of wrapped) viewer.send(payload);
      else if (!access?.secure || primary?.sourceId === access.sourceId)
        for (const payload of payloads) viewer.send(payload);
    }
  }
  webSocketClose(ws: WebSocket) {
    ws.close(1000);
    this.roster();
  }
  webSocketError(ws: WebSocket) {
    ws.close(1011);
    this.roster();
  }
  async alarm() {
    await this.access.alarm();
    this.roster();
  }
}
