# Limites conhecidos

## Capacidade e cotas

A política atual admite uma tela com três webcams, ou duas telas sem webcams. Uma tela sozinha pode usar até 1080p/30 FPS; outras fontes ativas reduzem o perfil VP8 para até 720p/30. Webcams usam até 640 × 360/15 FPS. A captura não amplia fontes menores e não inclui microfone.

A sala aceita até 12 conexões de espectadores. Mesmo dentro desse limite, o desempenho depende da capacidade de cada dispositivo para reproduzir as fontes.

Os cálculos atuais usam a franquia de 100 mil requisições/dia de Durable Objects Free e a proporção de 20 mensagens WebSocket recebidas para uma requisição de contabilização. Em seis horas, uma sala com 12 espectadores tem estimativa de:

| Configuração                                | Mídia e heartbeats, antes de operações de controle |
| ------------------------------------------- | -------------------------------------------------: |
| Uma tela, três webcams e áudio de uma aba   |                                 92.952 requisições |
| Duas telas, sem webcams, com áudio nas duas |                                 87.408 requisições |

Esses valores são simulações de cadência, não medições de seis horas em produção. A cota é compartilhada na conta; outras salas, uso anterior, reconexões e limites dos provedores também afetam a disponibilidade. Confira as [cotas vigentes da Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/) antes de planejar capacidade. O serviço pode falhar ao esgotar a franquia; a plataforma não reduz automaticamente a qualidade para evitar isso.

## Áudio e qualidade

PCM estéreo sem compressão consome aproximadamente 1,54 Mbps por aba com áudio, além do vídeo. Agrupar mensagens reduz requisições, mas não comprime esse conteúdo. O áudio é recebido pela rede mesmo quando outra fonte está selecionada; o espectador só reproduz a tela escolhida.

Os lotes de 100 ms podem acrescentar espera. A sincronização entre imagem e som varia, e redes com jitter podem causar cortes. Não há relógio audiovisual compartilhado, transcodificação, garantia de FPS sustentado ou medição de latência visual completa pelo RTT exibido.

A captura de áudio de aba depende do navegador e de sua seleção. Nesta versão, janela e tela inteira permanecem sem áudio. Chrome/Edge com WebCodecs são o fluxo principal; JPEG é uma opção de compatibilidade, com menor fluidez.

## Acesso e segurança

Participar da mesma Activity e autenticar-se é necessário para o fluxo privado. Não há uma whitelist fixa de amigos. A distribuição da Activity depende dos controles e da verificação do Discord.

A mídia passa pelo Relay e não possui garantia de criptografia ponta a ponta. O aplicativo não grava mídia, mas mantém sessões, metadados de sala e logs técnicos. Os identificadores de sala não têm um prazo automático de exclusão na implementação atual. Veja a [Política de Privacidade](../Privacy_Policy) e [SECURITY.md](../SECURITY.md).

Os testes automatizados usam Discord simulado e mídia de teste. A transmissão básica já foi usada na Activity com convidados. O modo de duas telas ainda precisa de testes mais longos com captura real e com os dispositivos e conexões dos participantes.
