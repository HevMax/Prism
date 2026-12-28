# Arquitetura do PRISM

## Por que WebSocket

O [proxy de Activities do Discord](https://docs.discord.com/developers/activities/development-guides/networking) não oferece suporte a WebRTC. O PRISM captura fora do iframe e usa WebSockets para transportar vídeo VP8 e áudio PCM até a sala, respeitando a origem da Activity para API e assets.

O Relay encaminha os pacotes para cada espectador sem recodificar o vídeo. Mais fontes aumentam o uso de banda e o trabalho de decodificação no dispositivo de quem assiste.

## Fluxo de acesso

1. O SDK inicializa dentro da Activity e solicita autorização de perfil ao Discord.
2. O Worker troca o código OAuth2, verifica a identidade e confirma participação na instância por uma consulta autenticada à API do Discord.
3. A instância determina a sala. A Activity recebe uma sessão válida por até 30 minutos.
4. Transmitir/Webcam gera um link de uso único, válido por até 60 segundos, com a autorização no fragmento da URL. O navegador a remove ao resgatar o link e recebe um cookie HttpOnly/Secure.
5. Cada WebSocket exige um ticket de uso único, válido por até 30 segundos. A autorização é transportada em subprotocolo, sem token na query string.
6. O Relay verifica validade e participação, aplica limites da sala e encaminha pacotes aos espectadores. Sair pelo botão da Activity revoga também seus transmissores.

Tela e webcam usam cookies distintos. O servidor armazena hashes dos tokens próprios, identidade e metadados necessários à sessão. A Activity pode restaurar uma sessão válida pelo sessionStorage, que inclui o token OAuth usado pelo SDK.

## Mídia e filas

| Componente                    | Responsabilidade                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `src/video-capture.ts`        | Seleção da fonte, permissões, transferência da track/stream e liberação de recursos |
| `src/video-encoder.worker.ts` | VP8, redimensionamento, keyframes, limite de FPS e fila limitada                    |
| `public/audio-worklet.js`     | Conversão da fonte capturada em PCM16 estéreo a 48 kHz                              |
| `src/audio.ts`                | Lotes de áudio, backpressure, reprodução, volume e mudo                             |
| `src/ViewerWall.tsx`          | Seleção e decodificação independente das fontes exibidas                            |
| `worker/index.ts`             | Admissão, limites, identificação e retransmissão das fontes                         |
| `worker/room-access.ts`       | Sessões, links, tickets, revogação e limpeza de registros vencidos                  |

Quando a rede não acompanha a transmissão, o encoder descarta quadros em vez de acumular vídeo atrasado. Para isso, verifica os créditos de envio e o buffer do socket. O receptor também limita a fila de decodificação e retoma a imagem a partir de um keyframe após perdas. Esconder a lateral desativa os decodificadores das fontes secundárias.

O áudio usa blocos PCM de 20 ms. O transmissor junta cinco blocos em uma mensagem de 100 ms; o Relay valida e distribui os blocos originais. Há um buffer de reprodução limitado para evitar crescimento contínuo do atraso. Não existe sincronização por relógio audiovisual compartilhado.

## Protocolos e compatibilidade

- `PRV1`: vídeo VP8 com sequência, timestamp, tipo e dimensões. Até 256 KiB por pacote.
- `PRA1`: bloco PCM16 estéreo, 960 amostras por canal, 48 kHz.
- `PRB1`: lote de cinco blocos PRA1, reduzindo a frequência de mensagens recebidas.
- `PRS1`: envelope que identifica a fonte atribuída pelo servidor.
- `prism.v3`: conexão autenticada com múltiplas fontes e atualizações de estado da sala.

O modo JPEG e o fluxo antigo de código manual permanecem para compatibilidade e regressão. Com `PHASE2_ENABLED=true`, o acesso legado sem autorização é recusado. O smoke test o habilita apenas no runtime local isolado, sem acesso a serviços externos.

## Modos da sala

Uma tela pode coexistir com até três webcams. Ao entrar uma segunda tela, o servidor encerra as webcams e impede novas câmeras até uma tela sair. Há no máximo uma fonte de cada tipo por participante.

Com duas telas, o encoder reduz o vídeo para até 1280 × 720/30 FPS. O Relay recusa quadros acima desse limite; JPEG também tem suas dimensões verificadas. O servidor não recodifica vídeo: durante a adaptação, quadros incompatíveis podem ser descartados.

Heartbeats a cada 15 segundos, limites sustentados de mídia e áudio em lotes reduzem o consumo. Os cálculos e os limites ficam em `src/usage-policy.ts` e possuem testes com relógio simulado.
