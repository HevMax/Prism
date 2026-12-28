import {
  bearer,
  cookieToken,
  hash,
  HttpError,
  instanceMembers,
  json,
  readJson,
  senderCookie,
  SESSION_MS,
  token,
  TOKEN_PATTERN,
  type AuthEnv,
  type Identity,
  type RoomIdentity,
} from "./security.ts";
import type { SourceKind } from "../src/source-protocol.ts";

type Session = {
  user: Identity;
  role: "member" | "sender";
  expiresAt: number;
  parent?: string;
};
type Handoff = { user: Identity; expiresAt: number; parent: string };
type Ticket = Session & {
  roleSocket: "send" | "watch";
  sessionHash: string;
  multiplex?: boolean;
  sourceKind?: SourceKind;
};
export type SocketAccess = {
  secure: true;
  role: "send" | "watch";
  userId: string;
  sessionHash: string;
  expiresAt: number;
  multiplex?: boolean;
  sourceKind?: SourceKind;
  name?: string;
  slot?: number;
  sourceId?: string;
  started?: boolean;
};

export class RoomAccess {
  private ctx: DurableObjectState;
  private env: AuthEnv;
  constructor(ctx: DurableObjectState, env: AuthEnv) {
    this.ctx = ctx;
    this.env = env;
  }
  async metadata() {
    const room = await this.ctx.storage.get<RoomIdentity>("room");
    if (!room) throw new HttpError(404, "Sala inexistente.");
    return room;
  }
  async requireMember(userId: string) {
    const room = await this.metadata();
    const state = await instanceMembers(room.instanceId, this.env);
    if (!state.members.includes(userId))
      throw new HttpError(403, "Você não está nesta Activity.");
  }
  async schedule() {
    const now = Date.now(),
      next = await this.ctx.storage.getAlarm();
    if (next === null || next > now + 60000)
      await this.ctx.storage.setAlarm(now + 60000);
  }
  async createSession(user: Identity, role: Session["role"], parent?: string) {
    const sessions = await this.ctx.storage.list<Session>({ prefix: "s:" });
    if (
      [...sessions.values()].filter((s) => s.expiresAt > Date.now()).length >=
      128
    )
      throw new HttpError(
        429,
        "Muitas sessões nesta sala. Aguarde alguns minutos.",
      );
    const value = token();
    const parentSession = parent
      ? await this.ctx.storage.get<Session>("s:" + parent)
      : undefined;
    if (
      parent &&
      (!parentSession ||
        parentSession.role !== "member" ||
        parentSession.user.id !== user.id ||
        parentSession.expiresAt <= Date.now())
    )
      throw new HttpError(401, "Entre novamente pela Activity.");
    const session: Session = {
      user,
      role,
      expiresAt: Math.min(
        Date.now() + SESSION_MS,
        parentSession?.expiresAt ?? Infinity,
      ),
      ...(parent ? { parent } : {}),
    };
    await this.ctx.storage.put("s:" + (await hash(value)), session);
    await this.schedule();
    return { token: value, ...session };
  }
  async session(
    req: Request,
    roomId: string,
    sender: boolean,
    checkMembership = true,
  ) {
    const options = sender ? await readJson(req.clone() as Request) : {};
    const cookieRoomId =
      options.kind === "camera" ? roomId + "-camera" : roomId;
    const value = sender ? cookieToken(req, cookieRoomId) : bearer(req);
    const key = await hash(value);
    const session = await this.ctx.storage.get<Session>("s:" + key);
    if (
      !session ||
      session.expiresAt <= Date.now() ||
      session.role !== (sender ? "sender" : "member")
    )
      throw new HttpError(
        401,
        "Sua sessão expirou. Entre novamente pela Activity.",
      );
    if (sender) {
      const parent = session.parent
        ? await this.ctx.storage.get<Session>("s:" + session.parent)
        : undefined;
      if (!parent || parent.expiresAt <= Date.now())
        throw new HttpError(401, "Entre novamente pela Activity.");
    }
    if (checkMembership) await this.requireMember(session.user.id);
    return { ...session, key, cookieRoomId };
  }
  async fetch(req: Request, roomId: string) {
    const action = new URL(req.url).pathname;
    if (action === "/internal/member") {
      const input = (await req.json()) as {
        user: Identity;
        room: RoomIdentity;
      };
      const existing = await this.ctx.storage.get<RoomIdentity>("room");
      if (existing && JSON.stringify(existing) !== JSON.stringify(input.room))
        throw new HttpError(409, "Sala incompatível.");
      await this.ctx.storage.put("room", input.room);
      return json(await this.createSession(input.user, "member"));
    }
    if (action === "/claim") {
      const input = await readJson(req);
      if (
        typeof input.handoff !== "string" ||
        !TOKEN_PATTERN.test(input.handoff)
      )
        throw new HttpError(401, "Link inválido.");
      const key = "h:" + (await hash(input.handoff));
      const handoff = await this.ctx.storage.get<Handoff>(key);
      if (!handoff || handoff.expiresAt <= Date.now())
        throw new HttpError(
          401,
          "O link expirou ou já foi usado. Gere outro na Activity.",
        );
      await this.requireMember(handoff.user.id);
      await this.ctx.storage.transaction(async (tx) => {
        const current = await tx.get<Handoff>(key);
        if (!current || current.expiresAt <= Date.now())
          throw new HttpError(401, "Link já utilizado ou expirado.");
        const parent = await tx.get<Session>("s:" + current.parent);
        if (!parent || parent.expiresAt <= Date.now())
          throw new HttpError(401, "Sessão da Activity encerrada.");
        await tx.delete(key);
      });
      const session = await this.createSession(
        handoff.user,
        "sender",
        handoff.parent,
      );
      return json(
        { user: session.user, expiresAt: session.expiresAt, roomId },
        200,
        {
          "Set-Cookie": senderCookie(
            input.kind === "camera" ? roomId + "-camera" : roomId,
            session.token,
          ),
        },
      );
    }
    const sender = action.startsWith("/sender/");
    const session = await this.session(
      req,
      roomId,
      sender,
      !action.endsWith("logout"),
    );
    if (action === "/handoff") {
      const limits = await this.ctx.storage.get<{
        count: number;
        until: number;
      }>("rate:" + session.user.id);
      const count = limits && limits.until > Date.now() ? limits.count + 1 : 1;
      if (count > 5)
        throw new HttpError(
          429,
          "Aguarde um minuto antes de gerar outro link.",
        );
      await this.ctx.storage.put("rate:" + session.user.id, {
        count,
        until: Date.now() + 60000,
      });
      const handoff = token();
      await this.ctx.storage.put("h:" + (await hash(handoff)), {
        user: session.user,
        parent: session.key,
        expiresAt: Date.now() + 60000,
      });
      return json({
        url: `${this.env.PUBLIC_ORIGIN}/?transmitir#room=${roomId}&handoff=${handoff}`,
        expiresIn: 60,
      });
    }
    if (action === "/ticket" || action === "/sender/ticket") {
      const options = await readJson(req);
      if (
        options.kind !== undefined &&
        options.kind !== "screen" &&
        options.kind !== "camera"
      )
        throw new HttpError(400, "Fonte inválida.");
      const tickets = await this.ctx.storage.list({ prefix: "t:" });
      if (tickets.size >= 128)
        throw new HttpError(
          429,
          "Muitas conexões pendentes. Aguarde um minuto.",
        );
      const value = token();
      await this.ctx.storage.put("t:" + (await hash(value)), {
        ...session,
        roleSocket: sender ? "send" : "watch",
        sessionHash: session.key,
        multiplex: options.version === 3,
        sourceKind: options.kind === "camera" ? "camera" : "screen",
        expiresAt: Math.min(session.expiresAt, Date.now() + 30000),
      } satisfies Ticket);
      return json({ ticket: value });
    }
    if (action === "/logout" || action === "/sender/logout") {
      const revoked = new Set([session.key]);
      if (!sender) {
        for (const [key, child] of await this.ctx.storage.list<Session>({
          prefix: "s:",
        }))
          if (child.parent === session.key) revoked.add(key.slice(2));
      }
      await this.ctx.storage.delete([...revoked].map((key) => "s:" + key));
      for (const ws of this.ctx.getWebSockets()) {
        if (revoked.has(ws.deserializeAttachment()?.sessionHash))
          ws.close(4401, "Sessão encerrada");
      }
      return json(
        { ok: true },
        200,
        sender
          ? { "Set-Cookie": senderCookie(session.cookieRoomId, "", true) }
          : {},
      );
    }
    if (action === "/status" || action === "/sender/status") {
      const sockets = this.ctx
        .getWebSockets()
        .map((ws) => ws.deserializeAttachment() as SocketAccess | null)
        .filter((s) => s?.secure && s.expiresAt > Date.now());
      return json({
        roomId,
        user: session.user,
        expiresAt: session.expiresAt,
        transmitting: sockets.some((s) => s?.role === "send"),
        viewers: sockets.filter((s) => s?.role === "watch").length,
      });
    }
    throw new HttpError(404, "Rota inexistente.");
  }
  async consumeTicket(
    req: Request,
    role: "send" | "watch",
  ): Promise<SocketAccess> {
    const protocols =
      req.headers
        .get("Sec-WebSocket-Protocol")
        ?.split(",")
        .map((s) => s.trim()) ?? [];
    const value = protocols.find((p) => p.startsWith("ticket."))?.slice(7);
    if (
      (!protocols.includes("prism.v2") && !protocols.includes("prism.v3")) ||
      !value ||
      !TOKEN_PATTERN.test(value)
    )
      throw new HttpError(401, "Conexão sem autorização.");
    const key = "t:" + (await hash(value));
    const ticket = await this.ctx.storage.transaction(async (tx) => {
      const current = await tx.get<Ticket>(key);
      if (
        !current ||
        current.expiresAt <= Date.now() ||
        current.roleSocket !== role
      )
        throw new HttpError(401, "Ticket inválido ou expirado.");
      if (!protocols.includes(current.multiplex ? "prism.v3" : "prism.v2"))
        throw new HttpError(401, "Versão de conexão incompatível.");
      const session = await tx.get<Session>("s:" + current.sessionHash);
      if (!session || session.expiresAt <= Date.now())
        throw new HttpError(401, "Sessão expirada.");
      await tx.delete(key);
      return current;
    });
    await this.requireMember(ticket.user.id);
    const session = await this.ctx.storage.transaction(async (tx) => {
      const current = await tx.get<Session>("s:" + ticket.sessionHash);
      if (
        !current ||
        current.expiresAt <= Date.now() ||
        ticket.expiresAt <= Date.now()
      )
        throw new HttpError(401, "Sessão encerrada.");
      if (current.role === "sender") {
        const parent = current.parent
          ? await tx.get<Session>("s:" + current.parent)
          : undefined;
        if (!parent || parent.expiresAt <= Date.now())
          throw new HttpError(401, "Sessão da Activity encerrada.");
      }
      return current;
    });
    return {
      secure: true,
      role,
      userId: ticket.user.id,
      sessionHash: ticket.sessionHash,
      expiresAt: session.expiresAt,
      name: session.user.name,
      multiplex: !!ticket.multiplex,
      sourceKind: ticket.sourceKind ?? "screen",
    };
  }
  async alarm() {
    const room = await this.ctx.storage.get<RoomIdentity>("room");
    if (!room) return;
    let members: string[] = [];
    try {
      members = (await instanceMembers(room.instanceId, this.env)).members;
    } catch {
      /* Falha fechada. */
    }
    for (const ws of this.ctx.getWebSockets()) {
      const access = ws.deserializeAttachment() as SocketAccess | null;
      if (
        access?.secure &&
        (access.expiresAt <= Date.now() || !members.includes(access.userId))
      )
        ws.close(4401, "Sessão Discord encerrada");
    }
    const records = await this.ctx.storage.list<{
      expiresAt?: number;
      until?: number;
    }>({ limit: 2048 });
    const expired = [...records]
      .filter(
        ([key, value]) =>
          key !== "room" && (value.expiresAt ?? value.until ?? 0) <= Date.now(),
      )
      .map(([key]) => key);
    if (expired.length) await this.ctx.storage.delete(expired);
    if (records.size > expired.length + 1 || this.ctx.getWebSockets().length)
      await this.schedule();
  }
}
