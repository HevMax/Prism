export type AuthEnv = {
  PHASE2_ENABLED?: string;
  DISCORD_APP_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  PUBLIC_ORIGIN?: string;
};
export type Identity = { id: string; name: string };
export type RoomIdentity = {
  instanceId: string;
  channelId: string;
  guildId: string | null;
};
export const SESSION_MS = 30 * 60 * 1000;
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const ROOM_PATTERN = /^[a-f0-9]{64}$/;

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export const enabled = (env: AuthEnv) => env.PHASE2_ENABLED === "true";
export const configured = (env: AuthEnv) =>
  !!(
    env.DISCORD_APP_ID &&
    /^\d{17,20}$/.test(env.DISCORD_APP_ID) &&
    env.DISCORD_CLIENT_SECRET &&
    env.DISCORD_BOT_TOKEN &&
    env.PUBLIC_ORIGIN
  );
export function json(value: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}
export function token() {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
export async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
export async function readJson(req: Request) {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    throw new HttpError(415, "Envie JSON.");
  const reader = req.body?.getReader();
  if (!reader) throw new HttpError(400, "Corpo ausente.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 4096) {
      await reader.cancel();
      throw new HttpError(413, "Pedido grande demais.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const result = JSON.parse(new TextDecoder().decode(bytes));
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error();
    return result as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "JSON inválido.");
  }
}
export function checkOrigin(req: Request, env: AuthEnv) {
  const origin = req.headers.get("Origin");
  const url = new URL(req.url);
  const local =
    (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
    origin === url.origin;
  if (
    !origin ||
    (!local &&
      origin !== env.PUBLIC_ORIGIN &&
      origin !== `https://${env.DISCORD_APP_ID}.discordsays.com`)
  )
    throw new HttpError(403, "Origem não permitida.");
}
export function bearer(req: Request) {
  const value = req.headers
    .get("Authorization")
    ?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!value) throw new HttpError(401, "Entre novamente pelo Discord.");
  return value;
}
export async function exchangeCode(
  code: string,
  env: AuthEnv,
): Promise<{ accessToken: string; user: Identity }> {
  const response = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    signal: AbortSignal.timeout(7000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.DISCORD_APP_ID!,
      client_secret: env.DISCORD_CLIENT_SECRET!,
      grant_type: "authorization_code",
      code,
    }),
  });
  if (!response.ok)
    throw new HttpError(
      response.status === 400 ? 401 : 503,
      "Não foi possível autenticar no Discord.",
    );
  const grant = (await response.json()) as {
    access_token?: string;
    scope?: string;
  };
  if (!grant.access_token || !grant.scope?.split(" ").includes("identify"))
    throw new HttpError(401, "Autorização Discord incompleta.");
  const identity = await fetch("https://discord.com/api/v10/users/@me", {
    signal: AbortSignal.timeout(7000),
    headers: { Authorization: `Bearer ${grant.access_token}` },
  });
  if (!identity.ok) throw new HttpError(401, "Identidade Discord inválida.");
  const user = (await identity.json()) as {
    id?: string;
    username?: string;
    global_name?: string;
  };
  if (!user.id || !/^\d{17,20}$/.test(user.id))
    throw new HttpError(401, "Identidade Discord inválida.");
  return {
    accessToken: grant.access_token,
    user: {
      id: user.id,
      name: user.global_name || user.username || "Participante",
    },
  };
}
export async function instanceMembers(instanceId: string, env: AuthEnv) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(instanceId))
    throw new HttpError(400, "Sessão Discord inválida.");
  const response = await fetch(
    `https://discord.com/api/applications/${env.DISCORD_APP_ID}/activity-instances/${instanceId}`,
    {
      signal: AbortSignal.timeout(7000),
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
    },
  );
  if (response.status === 404)
    throw new HttpError(403, "A sessão da Activity foi encerrada.");
  if (!response.ok)
    throw new HttpError(503, "Não foi possível verificar a sessão Discord.");
  const data = (await response.json()) as {
    application_id?: string;
    instance_id?: string;
    users?: string[];
    location?: { channel_id?: string; guild_id?: string };
  };
  if (
    data.application_id !== env.DISCORD_APP_ID ||
    data.instance_id !== instanceId ||
    !Array.isArray(data.users) ||
    !data.users.every((id) => typeof id === "string") ||
    !data.location?.channel_id
  )
    throw new HttpError(403, "Sessão Discord inválida.");
  return {
    members: data.users,
    room: {
      instanceId,
      channelId: data.location.channel_id,
      guildId: data.location.guild_id ?? null,
    } satisfies RoomIdentity,
  };
}
export function senderCookie(roomId: string, value: string, clear = false) {
  return `__Host-prism-${roomId}=${clear ? "" : value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_MS / 1000}`;
}
export function cookieToken(req: Request, roomId: string) {
  const match = req.headers
    .get("Cookie")
    ?.split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`__Host-prism-${roomId}=`))
    ?.split("=")[1];
  if (!match || !TOKEN_PATTERN.test(match))
    throw new HttpError(401, "Abra o transmissor pelo botão da Activity.");
  return match;
}
