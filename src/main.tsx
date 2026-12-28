import { useState, useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { capture } from "./capture";
import { captureVideo, type VideoProfile } from "./video-capture";
import { videoPlayer } from "./video-player";
import "./style.css";
import { Hub } from "./Hub";
const embedded =
  window.parent !== window || location.hostname.endsWith(".discordsays.com");
const sender =
  !embedded && new URLSearchParams(location.search).has("transmitir");
const randomCode = () =>
  crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
function App() {
  const [code, setCode] = useState(() => (sender ? randomCode() : ""));
  const [ready, setReady] = useState(!embedded);
  const [status, setStatus] = useState(
    embedded ? "Iniciando Discord" : "Desconectado",
  );
  const [ws, setWs] = useState<WebSocket | null>(null);
  const [fps, setFps] = useState(0),
    [rtt, setRtt] = useState<number>();
  const [sharing, setSharing] = useState(false),
    [live, setLive] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [profile, setProfile] = useState<VideoProfile>("1080-30");
  const [format, setFormat] = useState("");
  const [detail, setDetail] = useState("");
  const screen = useRef<HTMLElement>(null),
    lastFrame = useRef(0);
  const canvas = useRef<HTMLCanvasElement>(null),
    count = useRef(0);
  useEffect(() => {
    if (!embedded) return;
    async function init() {
      const { DiscordSDK } = await import("@discord/embedded-app-sdk");
      const sdk = new DiscordSDK(location.hostname.split(".")[0]);
      await sdk.ready();
      setReady(true);
      setStatus("Discord pronto");
    }
    init().catch(() => setStatus("Falha no SDK"));
  }, []);
  useEffect(() => {
    const syncFullscreen = () =>
      setExpanded(document.fullscreenElement === screen.current);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.fullscreenElement)
        setExpanded(false);
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    window.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      window.removeEventListener("keydown", escape);
    };
  }, []);
  async function toggleFullscreen() {
    if (expanded) {
      if (document.fullscreenElement === screen.current) {
        try {
          await document.exitFullscreen();
        } catch {
          return;
        }
      }
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (document.fullscreenEnabled && screen.current?.requestFullscreen) {
      try {
        await screen.current.requestFullscreen();
      } catch {
        // O proxy pode bloquear fullscreen nativo; mantém a Activity ampliada.
      }
    }
  }
  function connect() {
    const url = new URL(
      "/ws/" + code + "/" + (sender ? "send" : "watch"),
      location.href,
    );
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    setDetail("");
    setFormat("");
    const player = videoPlayer(
      canvas.current!,
      (width, height) => {
        if (socket.readyState !== 1) return;
        count.current++;
        lastFrame.current = performance.now();
        setLive(true);
        setFormat(`${width} × ${height} · VP8`);
      },
      () => {
        setDetail(
          "Não foi possível decodificar VP8. Use Chrome/Edge atual ou modo JPEG.",
        );
        socket.close(4002);
      },
    );
    setWs(socket);
    setStatus("Conectando…");
    let ping = 0,
      start = 0,
      timer: number,
      decoding = false;
    count.current = 0;
    lastFrame.current = 0;
    socket.onopen = () => {
      setStatus("Conectado");
      start = performance.now();
      function probe() {
        ping = performance.now();
        socket.send("ping");
      }
      probe();
      timer = window.setInterval(() => {
        const now = performance.now();
        setFps(Math.round((count.current * 1000) / (now - start)));
        start = now;
        setLive(lastFrame.current > 0 && now - lastFrame.current < 2500);
        count.current = 0;
        if (socket.readyState !== 1) return;
        if (!ping) probe();
        else if (now - ping > 8000) socket.close();
      }, 1000);
    };
    socket.onmessage = async ({ data }) => {
      if (data === "pong") {
        setRtt(Math.round(performance.now() - ping));
        ping = 0;
        return;
      }
      if (!(data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(data);
      if (bytes[0] !== 255 || bytes[1] !== 216) {
        player.receive(data);
        return;
      }
      if (decoding) return;
      decoding = true;
      try {
        const img = await createImageBitmap(
          new Blob([data], { type: "image/jpeg" }),
        );
        if (socket.readyState === 1) {
          const c = canvas.current!;
          c.width = img.width;
          c.height = img.height;
          c.getContext("2d")!.drawImage(img, 0, 0);
          count.current++;
          lastFrame.current = performance.now();
          setFormat(`${img.width} × ${img.height} · JPEG`);
          setLive(true);
        }
        img.close();
      } catch {
        socket.close(4002);
      } finally {
        decoding = false;
      }
    };
    socket.onclose = (e) => {
      clearInterval(timer);
      player.close();
      setWs(null);
      setLive(false);
      setSharing(false);
      setFps(0);
      setRtt(undefined);
      canvas.current!.width = 1;
      setStatus(
        e.code === 4001
          ? "Quadro grande demais"
          : e.code === 4002
            ? "Erro de imagem"
            : e.code === 1006
              ? "Falha de conexão"
              : "Desconectado",
      );
    };
  }
  const online = ws?.readyState === 1;
  const showCanvas = live && (!sender || profile === "jpeg");
  return (
    <main ref={screen} className={expanded ? "expanded" : ""}>
      <header>
        <b>
          <i />
          PRISM
        </b>
        <span>{sender ? "Transmissor" : "Espectador"}</span>
        <strong className={online ? "ok" : ""}>● {status}</strong>
      </header>
      <section>
        <canvas hidden={!showCanvas} ref={canvas} />
        {!showCanvas && (
          <article>
            <div className="prism" />
            <h1>
              {online
                ? sender
                  ? sharing
                    ? "Transmitindo"
                    : "Escolha uma tela"
                  : "Aguardando sinal"
                : sender
                  ? "Inicie uma transmissão"
                  : "Entre na transmissão"}
            </h1>
            <p>
              {sender
                ? "Teste público sem autenticação. Compartilhe apenas uma aba com conteúdo fictício."
                : online
                  ? "Os quadros aparecerão aqui assim que o envio começar."
                  : "Digite o código de 12 caracteres do transmissor."}
            </p>
            {detail && <p role="status">{detail}</p>}
            {sender && !sharing && (
              <label className="profile">
                Qualidade da transmissão
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as VideoProfile)}
                >
                  <option value="1080-30">1080p · 30 FPS</option>
                  <option value="720-30">720p · 30 FPS</option>
                  <option value="1080-60">1080p · 60 FPS (experimental)</option>
                  <option value="jpeg">JPEG · 720p · 5 FPS (compatível)</option>
                </select>
              </label>
            )}
            {!ws && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  connect();
                }}
              >
                <input
                  aria-label="Código"
                  placeholder="Código de teste"
                  readOnly={sender}
                  value={code}
                  maxLength={12}
                  onChange={(e) => setCode(e.target.value.trim().toUpperCase())}
                />
                <button disabled={!ready || !/^[A-F0-9]{12}$/.test(code)}>
                  {sender ? "Conectar" : "Entrar"}
                </button>
              </form>
            )}
            {sender && online && (
              <button
                disabled={sharing}
                onClick={() => {
                  setSharing(true);
                  setDetail("");
                  const onFrame = () => {
                    count.current++;
                    lastFrame.current = performance.now();
                    setLive(true);
                  };
                  const task =
                    profile === "jpeg"
                      ? capture(canvas.current!, ws!, onFrame)
                      : captureVideo(
                          canvas.current!,
                          ws!,
                          profile,
                          onFrame,
                          setFormat,
                          setDetail,
                        );
                  task.catch((error) => {
                    setSharing(false);
                    setStatus("Captura indisponível ou cancelada");
                    setDetail(
                      error instanceof Error
                        ? error.message
                        : "Falha na captura.",
                    );
                  });
                }}
              >
                Compartilhar aba
              </button>
            )}
            {!embedded && !sender && !ws && (
              <a href="?transmitir">Transmitir neste navegador ↗</a>
            )}
          </article>
        )}
      </section>
      <footer>
        <span>{ws ? code : "TESTE PÚBLICO"}</span>
        <small>
          {format && <span className="stream-format">{format}　</span>}
          {fps} FPS　{rtt ?? "—"} ms RTT
        </small>
        {!sender && (
          <button
            aria-pressed={expanded}
            onClick={() => void toggleFullscreen()}
          >
            {expanded ? "Sair da tela cheia" : "Tela cheia"}
          </button>
        )}
        {ws && <button onClick={() => ws.close()}>Encerrar</button>}
        {sender && sharing && (
          <span className="capture-note">
            {profile === "jpeg"
              ? "JPEG compatível: mantenha esta aba visível. Até 720p · alvo de 5 FPS."
              : "Vídeo comprimido. FPS efetivo depende da fonte, do computador e da conexão."}{" "}
            Sem áudio.
          </span>
        )}
      </footer>
    </main>
  );
}
function Entry() {
  const [config, setConfig] = useState<{
    phase2: boolean;
    configured: boolean;
    applicationId: string | null;
  }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch("/api/config")
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setConfig(await response.json());
      })
      .catch(() => setError(true));
  }, []);
  if (error)
    return (
      <main>
        <article>
          <h1>PRISM</h1>
          <p>Não foi possível carregar a sala. Atualize a Activity.</p>
        </article>
      </main>
    );
  if (!config)
    return (
      <main>
        <article>
          <h1>PRISM</h1>
          <p>Carregando sua sala…</p>
        </article>
      </main>
    );
  return config.phase2 ? <Hub config={config} /> : <App />;
}
createRoot(document.getElementById("root")!).render(<Entry />);
