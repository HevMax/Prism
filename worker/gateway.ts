import {
  bearer,
  checkOrigin,
  configured,
  enabled,
  exchangeCode,
  hash,
  HttpError,
  instanceMembers,
  json,
  readJson,
  ROOM_PATTERN,
  type AuthEnv,
} from "./security";

export type GatewayEnv = AuthEnv & { ROOM: DurableObjectNamespace };
export async function gateway(
  req: Request,
  env: GatewayEnv,
): Promise<Response | null> {
  const url = new URL(req.url);
  if (url.pathname === "/api/config")
    return json({
      phase2: enabled(env),
      configured: configured(env),
      applicationId: env.DISCORD_APP_ID ?? null,
    });
  if (!url.pathname.startsWith("/api/")) return null;
  if (!enabled(env) || !configured(env))
    throw new HttpError(
      503,
      "A integração com o Discord ainda está sendo configurada.",
    );
  if (req.method !== "POST") throw new HttpError(405, "Método não permitido.");
  checkOrigin(req, env);
  if (url.pathname === "/api/auth/session") {
    const data = await readJson(req);
    if (
      typeof data.code !== "string" ||
      data.code.length < 1 ||
      data.code.length > 2048 ||
      typeof data.instanceId !== "string" ||
      !/^[A-Za-z0-9_-]{1,200}$/.test(data.instanceId)
    )
      throw new HttpError(400, "Autorização Discord inválida.");
    const identity = await exchangeCode(data.code, env);
    const state = await instanceMembers(data.instanceId, env);
    if (!state.members.includes(identity.user.id))
      throw new HttpError(403, "Você não está nesta Activity.");
    const roomId = await hash(`${env.DISCORD_APP_ID}:${state.room.instanceId}`);
    const stub = env.ROOM.get(env.ROOM.idFromName("secure:" + roomId));
    const result = await stub.fetch(
      new Request("https://room/internal/member", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Prism-Room": roomId },
        body: JSON.stringify({ user: identity.user, room: state.room }),
      }),
    );
    if (!result.ok) return result;
    const session = (await result.json()) as Record<string, unknown>;
    return json({ ...session, roomId, accessToken: identity.accessToken });
  }
  const match = url.pathname.match(
    /^\/api\/rooms\/([a-f0-9]{64})\/(handoff|claim|ticket|status|logout|sender\/(?:ticket|status|logout))$/,
  );
  if (!match || !ROOM_PATTERN.test(match[1]))
    throw new HttpError(404, "Rota inexistente.");
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    throw new HttpError(415, "Envie JSON.");
  if (match[2] !== "claim" && !match[2].startsWith("sender/")) bearer(req);
  const headers = new Headers(req.headers);
  headers.set("X-Prism-Room", match[1]);
  return env.ROOM.get(env.ROOM.idFromName("secure:" + match[1])).fetch(
    new Request(`https://room/${match[2]}`, {
      method: req.method,
      headers,
      body: req.body,
    }),
  );
}
export function failure(error: unknown) {
  return json(
    {
      error:
        error instanceof HttpError
          ? error.message
          : "Não foi possível concluir a solicitação.",
    },
    error instanceof HttpError ? error.status : 503,
  );
}
