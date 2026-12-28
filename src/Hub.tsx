import { useEffect, useRef, useState } from "react";
import type { DiscordSDK } from "@discord/embedded-app-sdk";
import { capture } from "./capture";
import { captureVideo, type VideoProfile } from "./video-capture";
import { videoPlayer } from "./video-player";
import { audioPlayer } from "./audio";
import { readAudio, AUDIO_BYTES } from "./audio-protocol";
import {
  sourceSlot,
  type SourceInfo,
  type SourceKind,
} from "./source-protocol";
import { ViewerWall } from "./ViewerWall";
import {
  MAX_ACTIVE_SOURCES,
  canStartSource,
  HEARTBEAT_MS,
} from "./usage-policy";

type Config = {
  phase2: boolean;
  configured: boolean;
  applicationId: string | null;
};
type Session = {
  roomId: string;
  token?: string;
  user: { id: string; name: string };
  expiresAt: number;
};
const insideDiscord =
  window.parent !== window || location.hostname.endsWith(".discordsays.com");
const isSender =
  !insideDiscord && new URLSearchParams(location.search).has("transmitir");
const captureKind: SourceKind =
  new URLSearchParams(location.search).get("fonte") === "camera"
    ? "camera"
    : "screen";
const initialLink = new URLSearchParams(location.hash.slice(1));
const initialRoom =
  initialLink.get("room") ?? new URLSearchParams(location.search).get("room");
const roomPattern = /^[a-f0-9]{64}$/;
const sessionKey = (instance: string) => `prism:session:${instance}`;
function forgetSession(instance?: string) {
  try {
    if (instance) sessionStorage.removeItem(sessionKey(instance));
  } catch {
    /* Storage can be unavailable inside an embedded browser. */
  }
}

async function post<T>(path: string, body: unknown = {}, session?: Session) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
    },
    body: JSON.stringify(
      isSender
        ? { ...(body as Record<string, unknown>), kind: captureKind }
        : body,
    ),
  });
  const data = (await response.json()) as { error?: string };
  if (!response.ok)
    throw new Error(data.error || "Não foi possível concluir a solicitação.");
  return data as T;
}

export function Hub({ config }: { config: Config }) {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState(
    isSender ? "Vinculando transmissor…" : "Iniciando Discord…",
  );
  const [detail, setDetail] = useState("");
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(false),
    [live, setLive] = useState(false),
    [sharing, setSharing] = useState(false);
  const [profile, setProfile] = useState<VideoProfile>("1080-30");
  const [format, setFormat] = useState(""),
    [fps, setFps] = useState(0),
    [rtt, setRtt] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  const [sources, setSources] = useState<SourceInfo[]>([]),
    [selected, setSelected] = useState("");
  const [screenCount, setScreenCount] = useState(0),
    [cameraCount, setCameraCount] = useState(0);
  const screenCountRef = useRef(0);
  const occupiedKinds: SourceKind[] = [
    ...Array(screenCount).fill("screen"),
    ...Array(cameraCount).fill("camera"),
  ];
  const [fill, setFill] = useState(false),
    [hideSide, setHideSide] = useState(false);
  const sourcesRef = useRef<SourceInfo[]>([]),
    audioSlot = useRef<number | undefined>(undefined);
  useEffect(() => {
    const focus =
      sources.find(
        (source) => source.id === selected && source.kind === "screen",
      ) ?? sources.find((source) => source.kind === "screen");
    audioSlot.current = focus?.slot;
    audio.current?.reset();
  }, [sources, selected]);
  const [sound, setSound] = useState(false),
    [volume, setVolume] = useState(1);
  const [audioStatus, setAudioStatus] = useState(
    "Áudio apenas da aba compartilhada · sem microfone.",
  );
  const audio = useRef<ReturnType<typeof audioPlayer> | null>(null);
  const sdk = useRef<DiscordSDK | null>(null),
    socket = useRef<WebSocket | null>(null);
  const screen = useRef<HTMLElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const count = useRef(0),
    lastFrame = useRef(0),
    disposed = useRef(false);
  const connecting = useRef(false),
    generation = useRef(0);

  function connect(value: Session) {
    if (connecting.current || (socket.current && socket.current.readyState < 2))
      return;
    connecting.current = true;
    const attempt = ++generation.current;
    setStatus("Conectando à sala…");
    setDetail("");
    const action = isSender ? "sender/ticket" : "ticket";
    void post<{ ticket: string }>(
      `/api/rooms/${value.roomId}/${action}`,
      { version: 3, kind: captureKind },
      value,
    )
      .then(({ ticket }) => {
        if (disposed.current || generation.current !== attempt) return;
        const url = new URL(
          `/ws/rooms/${value.roomId}/${isSender ? "send" : "watch"}`,
          location.href,
        );
        url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
        const ws = new WebSocket(url, ["prism.v3", `ticket.${ticket}`]);
        socket.current = ws;
        audio.current ??= audioPlayer();
        audio.current.volume(volume);
        ws.binaryType = "arraybuffer";
        count.current = 0;
        lastFrame.current = 0;
        let timer = 0,
          lastProbe = 0,
          last = performance.now(),
          ping = 0,
          decoding = false;
        const draw = (width?: number, height?: number) => {
          count.current++;
          lastFrame.current = performance.now();
          setLive(true);
          if (width && height) setFormat(`${width} × ${height} · VP8`);
        };
        const player = videoPlayer(canvas.current!, draw, () => {
          setDetail(
            "Seu navegador não conseguiu decodificar o vídeo. Tente Chrome/Edge atual ou perfil JPEG.",
          );
          ws.close(4002);
        });
        ws.onopen = () => {
          if (disposed.current || generation.current !== attempt) {
            ws.close();
            return;
          }
          connecting.current = false;
          setOnline(true);
          setStatus("Sala conectada");
          const probe = () => {
            ping = performance.now();
            lastProbe = ping;
            ws.send("ping");
          };
          probe();
          timer = window.setInterval(() => {
            const now = performance.now();
            setFps(Math.round((count.current * 1000) / (now - last)));
            count.current = 0;
            last = now;
            setLive(lastFrame.current > 0 && now - lastFrame.current < 2500);
            if (ws.readyState !== 1) return;
            if (!ping && now - lastProbe >= HEARTBEAT_MS) probe();
            else if (ping && now - ping > 8000) ws.close();
          }, 1000);
        };
        ws.onmessage = async ({ data }) => {
          if (disposed.current || generation.current !== attempt) return;
          if (data === "pong") {
            setRtt(Math.round(performance.now() - ping));
            ping = 0;
            return;
          }
          if (typeof data === "string") {
            try {
              const message = JSON.parse(data);
              if (
                message.type === "sources" &&
                Array.isArray(message.sources)
              ) {
                sourcesRef.current = message.sources;
                screenCountRef.current =
                  message.screenCount ??
                  message.sources.filter(
                    (source: SourceInfo) => source.kind === "screen",
                  ).length;
                setScreenCount(screenCountRef.current);
                setCameraCount(
                  message.cameraCount ??
                    message.sources.filter(
                      (source: SourceInfo) => source.kind === "camera",
                    ).length,
                );
                setSources((previous) =>
                  JSON.stringify(previous) === JSON.stringify(message.sources)
                    ? previous
                    : message.sources,
                );
              }
            } catch {
              /* Ignore unknown control messages. */
            }
            return;
          }
          if (!(data instanceof ArrayBuffer)) return;
          const slot = sourceSlot(data);
          if (slot) {
            if (
              slot === audioSlot.current &&
              data.byteLength === AUDIO_BYTES + 8
            ) {
              const payload = data.slice(8);
              if (readAudio(payload)) audio.current?.receive(payload);
            }
            return;
          }
          if (readAudio(data)) {
            audio.current?.receive(data);
            return;
          }
          const bytes = new Uint8Array(data);
          if (bytes[0] !== 255 || bytes[1] !== 216) {
            player.receive(data);
            return;
          }
          if (decoding) return;
          decoding = true;
          try {
            const image = await createImageBitmap(
              new Blob([data], { type: "image/jpeg" }),
            );
            try {
              if (ws.readyState !== 1) return;
              canvas.current!.width = image.width;
              canvas.current!.height = image.height;
              canvas.current!.getContext("2d")!.drawImage(image, 0, 0);
              draw();
              setFormat(`${image.width} × ${image.height} · JPEG`);
            } finally {
              image.close();
            }
          } catch {
            ws.close(4002);
          } finally {
            decoding = false;
          }
        };
        ws.onerror = () =>
          setDetail(
            "Não foi possível conectar. A sala permite uma tela com três webcams, ou duas telas sem webcam. Sua fonte pode já estar aberta ou a sessão expirou.",
          );
        ws.onclose = ({ code }) => {
          clearInterval(timer);
          player.close();
          if (socket.current !== ws) return;
          audio.current?.close();
          audio.current = null;
          setSound(false);
          sourcesRef.current = [];
          setSources([]);
          screenCountRef.current = 0;
          setScreenCount(0);
          setCameraCount(0);
          socket.current = null;
          if (disposed.current || generation.current !== attempt) return;
          connecting.current = false;
          setOnline(false);
          setLive(false);
          setSharing(false);
          setFps(0);
          setRtt(undefined);
          canvas.current!.width = 1;
          if (code === 4401) {
            setSession(null);
            setStatus("Sessão encerrada");
            setDetail("Entre novamente pela Activity do Discord.");
          } else {
            setStatus("Desconectado");
            if (code === 4003)
              setDetail(
                "Webcam encerrada: duas telas estão compartilhando a sala. Webcams voltam a ficar disponíveis quando uma tela sair.",
              );
          }
        };
      })
      .catch((error) => {
        if (disposed.current || generation.current !== attempt) return;
        connecting.current = false;
        setStatus("Não foi possível entrar");
        setDetail(error.message);
      });
  }

  useEffect(() => {
    disposed.current = false;
    async function init() {
      if (!config.configured || !config.applicationId) {
        setStatus("Configuração em andamento");
        setDetail("A integração do PRISM com o Discord ainda não foi ativada.");
        return;
      }
      if (insideDiscord) {
        const { DiscordSDK } = await import("@discord/embedded-app-sdk");
        const client = new DiscordSDK(config.applicationId);
        sdk.current = client;
        await client.ready();
        if (disposed.current) return;
        setReady(true);
        setStatus("Discord pronto");
        try {
          const cached = JSON.parse(
            sessionStorage.getItem(sessionKey(client.instanceId)) || "null",
          ) as (Session & { accessToken: string }) | null;
          if (
            cached &&
            cached.expiresAt > Date.now() &&
            roomPattern.test(cached.roomId) &&
            cached.token &&
            cached.accessToken
          ) {
            setStatus("Restaurando sua sessão…");
            const auth = await client.commands.authenticate({
              access_token: cached.accessToken,
            });
            if (auth.user.id !== cached.user.id)
              throw new Error("Sessão incompatível");
            const current = await post<Session>(
              `/api/rooms/${cached.roomId}/status`,
              {},
              cached,
            );
            if (disposed.current) return;
            const restored = { ...current, token: cached.token };
            setSession(restored);
            connect(restored);
          } else forgetSession(client.instanceId);
        } catch {
          forgetSession(client.instanceId);
          if (!disposed.current) setStatus("Discord pronto");
        }
      } else if (isSender && initialRoom && roomPattern.test(initialRoom)) {
        const handoff = initialLink.get("handoff");
        history.replaceState(
          null,
          "",
          `?transmitir&room=${initialRoom}&fonte=${captureKind}`,
        );
        const value = handoff
          ? await post<Session>(`/api/rooms/${initialRoom}/claim`, { handoff })
          : await post<Session>(`/api/rooms/${initialRoom}/sender/status`);
        if (disposed.current) return;
        setSession(value);
        setReady(true);
        connect(value);
      } else {
        setStatus("Abra pelo Discord");
        setDetail(
          isSender
            ? "Na Activity, clique em Transmitir para vincular este navegador à sala."
            : "Abra a Activity PRISM para entrar na sua sala.",
        );
      }
    }
    init().catch((error) => {
      if (!disposed.current) {
        setStatus("Não foi possível iniciar");
        setDetail(error.message);
      }
    });
    const fullscreen = () =>
      setExpanded(document.fullscreenElement === screen.current);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.fullscreenElement)
        setExpanded(false);
    };
    const leave = () => socket.current?.close();
    document.addEventListener("fullscreenchange", fullscreen);
    window.addEventListener("keydown", escape);
    window.addEventListener("pagehide", leave);
    return () => {
      disposed.current = true;
      generation.current++;
      connecting.current = false;
      socket.current?.close();
      audio.current?.close();
      audio.current = null;
      document.removeEventListener("fullscreenchange", fullscreen);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("pagehide", leave);
    };
  }, [config]);

  async function login() {
    if (!sdk.current || busy) return;
    setBusy(true);
    setDetail("");
    let stage = "autorização no Discord";
    try {
      const { code } = await sdk.current.commands.authorize({
        client_id: config.applicationId!,
        response_type: "code",
        state: crypto.randomUUID(),
        prompt: "none",
        scope: ["identify"],
      });
      stage = "validação da identidade e da sala";
      const value = await post<Session & { accessToken: string }>(
        "/api/auth/session",
        { code, instanceId: sdk.current.instanceId },
      );
      stage = "autenticação da Activity";
      const auth = await sdk.current.commands.authenticate({
        access_token: value.accessToken,
      });
      if (disposed.current) return;
      if (auth.user.id !== value.user.id)
        throw new Error("Identidade Discord incompatível. Reabra a Activity.");
      const membership: Session = {
        roomId: value.roomId,
        token: value.token,
        user: value.user,
        expiresAt: value.expiresAt,
      };
      setSession(membership);
      try {
        sessionStorage.setItem(
          sessionKey(sdk.current.instanceId),
          JSON.stringify({ ...membership, accessToken: value.accessToken }),
        );
      } catch {
        /* Login still works when session storage is blocked. */
      }
      connect(membership);
    } catch (error) {
      // RPC errors can be plain objects rather than Error instances.
      // Display only their numeric code; never serialize RPC payloads or tokens.
      const rpcCode =
        error &&
        typeof error === "object" &&
        "code" in error &&
        typeof error.code === "number" &&
        Number.isSafeInteger(error.code)
          ? ` (código ${error.code})`
          : "";
      setDetail(
        error instanceof Error
          ? `Falha na ${stage}: ${error.message}`
          : `Falha na ${stage}${rpcCode}. Reabra a Activity e tente novamente.`,
      );
    } finally {
      setBusy(false);
    }
  }
  async function launch(kind: SourceKind = "screen") {
    if (!session || !sdk.current || busy) return;
    setBusy(true);
    setDetail("");
    try {
      const { url } = await post<{ url: string }>(
        `/api/rooms/${session.roomId}/handoff`,
        {},
        session,
      );
      const target = new URL(url);
      target.searchParams.set("fonte", kind);
      const result = await sdk.current.commands.openExternalLink({
        url: target.href,
      });
      setDetail(
        result.opened === false
          ? "A abertura foi cancelada. Clique em Transmitir para tentar novamente."
          : "No navegador, escolha a aba ou janela. Mantenha esta Activity aberta enquanto transmite.",
      );
    } catch (error) {
      setDetail(
        error instanceof Error
          ? error.message
          : "Não foi possível abrir o transmissor.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function invite() {
    try {
      await sdk.current?.commands.openInviteDialog();
    } catch {
      setDetail(
        "O convite está disponível em canais de servidor com permissão para criar convites.",
      );
    }
  }
  async function leave() {
    audio.current?.close();
    audio.current = null;
    setSound(false);
    forgetSession(sdk.current?.instanceId);
    generation.current++;
    connecting.current = false;
    socket.current?.close();
    if (session) {
      try {
        await post(
          `/api/rooms/${session.roomId}/${isSender ? "sender/" : ""}logout`,
          {},
          session,
        );
      } catch {
        /* A captura local e o socket já foram encerrados. */
      }
    }
    setSession(null);
    setOnline(false);
    setLive(false);
    setSharing(false);
    setStatus("Sessão encerrada");
  }
  async function fullscreen() {
    if (expanded) {
      if (document.fullscreenElement === screen.current)
        await document.exitFullscreen().catch(() => {});
      setExpanded(false);
    } else {
      setExpanded(true);
      if (document.fullscreenEnabled)
        await screen.current?.requestFullscreen().catch(() => {});
    }
  }
  function share() {
    const ws = socket.current;
    if (!ws || ws.readyState !== 1 || sharing) return;
    setSharing(true);
    setDetail("");
    const sent = () => {
      count.current++;
      lastFrame.current = performance.now();
      setLive(true);
    };
    const task =
      profile === "jpeg" && captureKind !== "camera"
        ? capture(canvas.current!, ws, sent, setAudioStatus)
        : captureVideo(
            canvas.current!,
            ws,
            profile,
            sent,
            setFormat,
            setDetail,
            setAudioStatus,
            captureKind,
            sourcesRef.current.length,
            screenCountRef.current,
          );
    task.catch((error) => {
      setSharing(false);
      setDetail(error instanceof Error ? error.message : "Captura cancelada.");
    });
  }
  const showWall = !isSender && !!socket.current && sources.length > 0;
  const showCanvas =
    isSender && live && profile === "jpeg" && captureKind !== "camera";
  return (
    <main
      className={`hub ${expanded ? "expanded" : ""} ${hideSide ? "hide-side" : ""}`}
      ref={screen}
    >
      <header>
        <b>
          <i />
          PRISM
        </b>
        <span>
          {isSender
            ? captureKind === "camera"
              ? "Webcam · sem microfone"
              : "Transmissor"
            : "Sua sala no Discord"}
        </span>
        <strong className={online ? "ok" : ""}>● {status}</strong>
      </header>
      <section>
        <canvas ref={canvas} hidden={!showCanvas} />
        {showWall && (
          <ViewerWall
            sources={sources}
            socket={socket.current!}
            selected={selected}
            select={setSelected}
            fill={fill}
            hideSide={hideSide}
          />
        )}
        {!showCanvas && !showWall && (
          <article className="hub-card">
            <div className="prism" />
            <div className="hub-eyebrow">
              {isSender
                ? session
                  ? "VINCULADO À ACTIVITY"
                  : "TRANSMISSÃO PELO NAVEGADOR"
                : "JUNTOS NA MESMA SALA"}
            </div>
            <h1>
              {isSender
                ? sharing
                  ? "Você está transmitindo"
                  : "Escolha o que compartilhar"
                : session
                  ? "Sua sala está pronta"
                  : "Entre na sua sala"}
            </h1>
            <p>
              {isSender
                ? captureKind === "camera"
                  ? "Ative sua câmera no navegador. A imagem aparecerá na Activity, sem microfone."
                  : "Escolha uma aba ou janela no navegador. A imagem aparecerá na Activity; mantenha-a aberta no Discord."
                : session
                  ? "Assista à transmissão ou abra o transmissor no navegador. Seus amigos entram pela mesma Activity."
                  : "Conecte sua identidade Discord para encontrar automaticamente a sala desta Activity."}
            </p>
            {detail && (
              <p className="hub-message" role="status">
                {detail}
              </p>
            )}
            {!insideDiscord && !isSender && config.applicationId && (
              <a
                className="hub-link"
                href={`https://discord.com/activities/${config.applicationId}`}
              >
                Abrir PRISM no Discord ↗
              </a>
            )}
            {insideDiscord && !session && (
              <button disabled={!ready || busy} onClick={() => void login()}>
                {busy ? "Entrando…" : "Entrar na sala"}
              </button>
            )}
            {isSender && session && (
              <>
                {captureKind !== "camera" && (
                  <label className="profile">
                    Qualidade
                    <select
                      value={
                        screenCount >= 2 && profile !== "jpeg"
                          ? "720-30"
                          : profile
                      }
                      disabled={sharing}
                      onChange={(e) =>
                        setProfile(e.target.value as VideoProfile)
                      }
                    >
                      <option value="1080-30" disabled={screenCount >= 2}>
                        1080p · 30 FPS
                      </option>
                      <option value="720-30">720p · 30 FPS</option>
                      <option value="jpeg">JPEG · 5 FPS (compatível)</option>
                    </select>
                  </label>
                )}
                {captureKind === "camera" && (
                  <p>
                    A câmera será solicitada ao clicar abaixo. Até 640 × 360 ·
                    15 FPS · sem microfone.
                  </p>
                )}
                {screenCount >= 2 && (
                  <p>
                    Duas telas: até 720p · 30 FPS. Webcams indisponíveis neste
                    modo.
                  </p>
                )}
                {!online && (
                  <button onClick={() => connect(session)}>Reconectar</button>
                )}
                {online && (
                  <button disabled={sharing} onClick={share}>
                    {sharing
                      ? "Compartilhando"
                      : captureKind === "camera"
                        ? "Ativar webcam"
                        : "Compartilhar aba ou janela"}
                  </button>
                )}
              </>
            )}
          </article>
        )}
        {(showCanvas || showWall) && detail && (
          <p className="hub-toast" role="status">
            {detail}
          </p>
        )}
        {insideDiscord && session && (
          <nav className="hub-actions" aria-label="Controles da sala">
            <button
              disabled={
                busy ||
                !canStartSource(occupiedKinds, "screen") ||
                sources.some(
                  (source) =>
                    source.kind === "screen" &&
                    source.userId === session.user.id,
                )
              }
              onClick={() => void launch()}
            >
              {busy ? "Abrindo…" : "Transmitir"}
            </button>
            <button
              disabled={
                busy ||
                !canStartSource(occupiedKinds, "camera") ||
                sources.some(
                  (source) =>
                    source.kind === "camera" &&
                    source.userId === session.user.id,
                )
              }
              onClick={() => void launch("camera")}
            >
              Webcam
            </button>
            <button onClick={() => void invite()}>Convidar</button>
            {!online && (
              <button onClick={() => connect(session)}>Reconectar</button>
            )}
          </nav>
        )}
      </section>
      <footer>
        <span>
          {session ? `Conectado como ${session.user.name}` : "PRISM · DISCORD"}
        </span>
        <small>
          {format && `${format}　`}
          {isSender
            ? `${fps} FPS`
            : `${sources.length}/${MAX_ACTIVE_SOURCES} fontes`}
          　{rtt ?? "—"} ms RTT
        </small>
        {!isSender && (
          <>
            <button aria-pressed={fill} onClick={() => setFill(!fill)}>
              {fill ? "Mostrar imagem inteira" : "Preencher (cortar bordas)"}
            </button>
            <button
              aria-pressed={hideSide}
              onClick={() => setHideSide(!hideSide)}
            >
              {hideSide ? "Mostrar lateral" : "Ocultar lateral"}
            </button>
            {session && (
              <>
                <button
                  disabled={!online}
                  aria-pressed={sound}
                  onClick={() => {
                    if (sound) {
                      audio.current?.mute();
                      setSound(false);
                    } else
                      void audio.current
                        ?.enable()
                        .then(() => setSound(true))
                        .catch(() =>
                          setDetail(
                            "Clique em Ativar som para liberar o áudio no Discord.",
                          ),
                        );
                  }}
                >
                  {sound ? "Silenciar" : "Ativar som"}
                </button>
                <label>
                  Volume{" "}
                  <input
                    aria-label="Volume da transmissão"
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={volume}
                    onChange={(event) => {
                      const value = Number(event.target.value);
                      setVolume(value);
                      audio.current?.volume(value);
                    }}
                  />
                </label>
              </>
            )}
            <button aria-pressed={expanded} onClick={() => void fullscreen()}>
              {expanded ? "Sair da tela cheia" : "Tela cheia"}
            </button>
          </>
        )}
        {session && (
          <button onClick={() => void leave()}>
            {isSender ? "Encerrar transmissão" : "Sair"}
          </button>
        )}
        <span className="capture-note">
          {isSender
            ? `${audioStatus} A transmissão depende de sua presença na Activity.`
            : sound
              ? "Som da transmissão ativado."
              : "Som da transmissão silenciado."}
        </span>
      </footer>
    </main>
  );
}
