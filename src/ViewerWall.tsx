import { useEffect, useRef, useState } from "react";
import { readSource, type SourceInfo } from "./source-protocol";
import { readAudio } from "./audio-protocol";
import { videoPlayer } from "./video-player";
import { MAX_ACTIVE_SOURCES } from "./usage-policy";

function Tile({
  source,
  socket,
  fill,
  onSelect,
  primary = false,
}: {
  source: SourceInfo;
  socket: WebSocket;
  fill: boolean;
  onSelect: () => void;
  primary?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [signal, setSignal] = useState(false),
    [fps, setFps] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    let closed = false,
      decoding = false,
      count = 0,
      lastFrame = 0,
      clock = performance.now();
    setSignal(false);
    setError("");
    const drawn = () => {
      count++;
      lastFrame = performance.now();
      setSignal(true);
    };
    const player = videoPlayer(canvas.current!, drawn, () =>
      setError("Vídeo indisponível neste navegador"),
    );
    const receive = async ({ data }: MessageEvent) => {
      if (!(data instanceof ArrayBuffer)) return;
      const wrapped = readSource(data, source.slot);
      if (
        !wrapped ||
        wrapped.slot !== source.slot ||
        readAudio(wrapped.payload)
      )
        return;
      const bytes = new Uint8Array(wrapped.payload);
      if (bytes[0] !== 255 || bytes[1] !== 216) {
        player.receive(wrapped.payload);
        return;
      }
      if (decoding) return;
      decoding = true;
      try {
        const image = await createImageBitmap(
          new Blob([wrapped.payload], { type: "image/jpeg" }),
        );
        try {
          if (closed || !canvas.current) return;
          canvas.current.width = image.width;
          canvas.current.height = image.height;
          canvas.current.getContext("2d")!.drawImage(image, 0, 0);
          drawn();
        } finally {
          image.close();
        }
      } catch {
        setError("Não foi possível exibir esta fonte");
      } finally {
        decoding = false;
      }
    };
    socket.addEventListener("message", receive);
    const timer = setInterval(() => {
      const now = performance.now();
      setFps(Math.round((count * 1000) / (now - clock)));
      count = 0;
      clock = now;
      setSignal(lastFrame > 0 && now - lastFrame < 2500);
    }, 1000);
    return () => {
      closed = true;
      clearInterval(timer);
      socket.removeEventListener("message", receive);
      player.close();
    };
  }, [socket, source.id, source.slot]);
  return (
    <div className={`source-tile ${primary ? "primary" : ""}`}>
      <canvas
        ref={canvas}
        onClick={onSelect}
        style={{ objectFit: fill ? "cover" : "contain" }}
        aria-label={`${source.kind === "camera" ? "Webcam" : "Transmissão"} de ${source.name}`}
      />
      {(!signal || error) && (
        <div className="source-wait">{error || "Aguardando imagem…"}</div>
      )}
      <button
        className="source-caption"
        onClick={onSelect}
        title="Destacar esta fonte"
      >
        {source.kind === "camera" ? "◉" : "▣"} {source.name}{" "}
        <small>{fps} FPS</small>
      </button>
    </div>
  );
}

export function ViewerWall({
  sources,
  socket,
  selected,
  select,
  fill,
  hideSide = false,
}: {
  sources: SourceInfo[];
  socket: WebSocket;
  selected: string;
  select: (id: string) => void;
  fill: boolean;
  hideSide?: boolean;
}) {
  const [grid, setGrid] = useState(false);
  const [tab, setTab] = useState<"camera" | "screen" | null>(null);
  const focus =
    sources.find((source) => source.id === selected) ??
    sources.find((source) => source.kind === "screen") ??
    sources[0];
  const cameras = sources.filter((source) => source.kind === "camera");
  const activeTab = !cameras.length
    ? "screen"
    : !sources.some((source) => source.kind === "screen")
      ? "camera"
      : (tab ?? "camera");
  const list = sources.filter(
    (source) => source.id !== focus?.id && source.kind === activeTab,
  );
  return (
    <div className={`viewer-wall ${grid ? "is-grid" : "is-focus"}`}>
      <div className="wall-toolbar">
        <span>
          {sources.length}/{MAX_ACTIVE_SOURCES} fontes · 1 tela + 3 webcams ou 2
          telas sem webcam (720p)
        </span>
        <button aria-pressed={grid} onClick={() => setGrid(!grid)}>
          {grid ? "Destacar uma" : "Ver em grade"}
        </button>
      </div>
      {grid ? (
        <div className="wall-grid" data-count={sources.length}>
          {sources.map((source) => (
            <Tile
              key={source.id}
              source={source}
              socket={socket}
              fill={fill}
              onSelect={() => {
                select(source.id);
                setGrid(false);
              }}
            />
          ))}
        </div>
      ) : (
        <div
          className={`wall-focus ${hideSide || sources.length === 1 ? "solo" : ""}`}
        >
          <div className="wall-main">
            {focus && (
              <Tile
                key={focus.id}
                source={focus}
                socket={socket}
                fill={fill}
                primary
                onSelect={() => {}}
              />
            )}
          </div>
          {!hideSide && sources.length > 1 && (
            <aside className="wall-side">
              <nav aria-label="Fontes da sala">
                <button
                  aria-pressed={activeTab === "camera"}
                  onClick={() => setTab("camera")}
                >
                  Webcams ({cameras.length})
                </button>
                <button
                  aria-pressed={activeTab === "screen"}
                  onClick={() => setTab("screen")}
                >
                  Transmissões ({sources.length - cameras.length})
                </button>
              </nav>
              <div className="wall-thumbs">
                {list.map((source) => (
                  <Tile
                    key={source.id}
                    source={source}
                    socket={socket}
                    fill={false}
                    onSelect={() => select(source.id)}
                  />
                ))}
                {!list.length && <p>Nenhuma outra fonte nesta aba.</p>}
              </div>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
