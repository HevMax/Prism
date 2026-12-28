# PRISM

**Compartilhamento de tela, áudio da aba e webcams em uma Discord Activity.**

[![CI](https://github.com/HevMax/Prism/actions/workflows/ci.yml/badge.svg)](https://github.com/HevMax/Prism/actions/workflows/ci.yml)

O PRISM permite compartilhar tela, som da aba e webcam com outras pessoas em uma Activity do Discord. Quem transmite abre a captura no navegador; quem assiste acompanha pelo Discord e pode escolher a tela principal, mudar a visualização e ajustar o volume.

Como o proxy de Activities não oferece suporte a WebRTC, a transmissão usa WebCodecs e WebSockets, com um Cloudflare Durable Object para cada sala.

## Funcionalidades

| Modo da sala     | Tela                                                                     | Webcams                      |
| ---------------- | ------------------------------------------------------------------------ | ---------------------------- |
| Tela com webcams | Uma tela, até 1080p/30 FPS quando sozinha; até 720p/30 com outras fontes | Até três, em até 360p/15 FPS |
| Duas telas       | Até duas, limitadas a 720p/30 FPS                                        | Desativadas automaticamente  |

- Áudio somente da aba selecionada, sem captura direta de microfone.
- Tela principal com outras fontes na lateral ou em grade.
- Controle de volume para cada espectador, com som da tela selecionada.
- Tela cheia, opção de esconder a lateral e de preencher a imagem cortando as bordas.
- Sala criada a partir da Activity, sem precisar copiar códigos entre participantes.
- Até 12 conexões de espectadores. Cada participante pode compartilhar uma tela e uma webcam, respeitando o modo da sala.

A resolução e o FPS alcançados dependem do dispositivo, do navegador e da conexão.

## Arquitetura

```mermaid
flowchart LR
    D[Discord Activity / React] -->|OAuth2 e participação| A[Worker / API]
    A --> I[API do Discord]
    A --> R[Relay / Durable Object]
    B[Navegador transmissor] -->|Captura + VP8 / PCM| R
    R -->|WebSocket autenticado| D
    D --> C[Canvas / Web Audio]
```

**Frontend:** React 19, TypeScript e Vite. A codificação VP8 roda em um worker do navegador; AudioWorklet captura o áudio da aba e Web Audio controla a reprodução.

**Backend:** Cloudflare Workers e um Relay por sala, implementado como Durable Object com SQLite. A mídia é retransmitida sem gravação; o banco guarda metadados e autorizações de sessão.

**Autorização:** o servidor troca o código OAuth2, verifica a identidade e consulta os participantes da Activity. Links de abertura e tickets de conexão são de uso único. O logout revoga os transmissores vinculados.

Mais detalhes em [arquitetura](docs/architecture.md) e [limites conhecidos](docs/limitations.md).

## Executar e testar

Requisito: **Node.js 24** e npm.

```bash
git clone https://github.com/HevMax/Prism.git
cd Prism
cp wrangler.example.jsonc wrangler.jsonc
npm ci
npm test
```

No PowerShell, use `Copy-Item wrangler.example.jsonc wrangler.jsonc`. Se a execução de scripts estiver bloqueada, use `npm.cmd` e `npx.cmd`.

`npm test` compila o aplicativo e testa a captura, a autorização e a transmissão em um servidor local temporário. O Discord é simulado nos testes, então você não precisa de conta Cloudflare nem de tokens reais. O servidor encerra ao terminar.

| Comando              | Finalidade                                                                 |
| -------------------- | -------------------------------------------------------------------------- |
| `npm run build`      | TypeScript e bundle de produção                                            |
| `npm run test:unit`  | Captura, protocolos, áudio e estimativas de consumo; execute o build antes |
| `npm run test:auth`  | Bundle de teste e validação de autorização com Discord simulado            |
| `npm run test:smoke` | Teste HTTP/WebSocket isolado; usa o bundle gerado por `test:auth`          |
| `npm run dev`        | Build e servidor Wrangler local                                            |

São 25 testes isolados, 14 de autorização e integração, além de um teste de transmissão JPEG/VP8. Câmera, áudio e desempenho também precisam ser conferidos no Discord com dispositivos reais.

## Usar a Activity

O [aplicativo no Discord](https://discord.com/activities/1586781611569979615) ainda está em teste. Para entrar, é preciso aceitar o convite de testador e habilitar o modo de teste no Discord. Abrir o link sozinho não libera o acesso. A disponibilidade na busca depende da distribuição e verificação pelo Discord.

Para configurar sua própria Activity, siga o [guia de desenvolvimento](docs/development.md). Use o modelo de configuração incluído no repositório e mantenha suas credenciais fora do Git.

## Limites e segurança

O PRISM usa infraestrutura gratuita, sujeita a cotas. O cálculo de consumo estima até seis horas para uma sala com a franquia disponível; esse tempo ainda não foi medido em uma sessão contínua de produção. O áudio PCM usa mais banda que formatos comprimidos, e pode haver diferença de sincronização entre imagem e som.

O áudio e o vídeo passam pelo servidor de retransmissão, sem garantia de criptografia ponta a ponta. O PRISM não grava transmissões, mas outros participantes podem gravar o que recebem. Dados de sessão e logs técnicos são armazenados conforme a Política de Privacidade.

Há dois alertas altos de dependências no último `npm audit`, relacionados ao SDK Discord/Zod, sem correção automática indicada. Consulte [SECURITY.md](SECURITY.md) para os detalhes e o canal de relato.

## Contato e documentos

- [Política de Privacidade](Privacy_Policy)
- [Termos de Serviço](Termos_de_Serviço)
- Desenvolvido por [HevMax](https://github.com/HevMax).

O código está disponível para consulta. O repositório ainda não tem licença de reutilização; entre em contato com o autor se quiser usá-lo em outro projeto. Os Termos de Serviço tratam do uso do aplicativo.
