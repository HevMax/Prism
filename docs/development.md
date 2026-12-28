# Desenvolvimento e configuração

## Testes sem contas externas

Instale Node.js 24, copie `wrangler.example.jsonc` para `wrangler.jsonc` e execute:

```bash
npm ci
npm test
```

O `wrangler.jsonc` fica apenas na sua máquina, fora do Git. Os testes usam contas fictícias e respostas simuladas da API do Discord. O teste de transmissão inicia o Miniflare em uma porta local disponível, com armazenamento separado, e o encerra ao terminar. Ele não acessa os recursos nem as transmissões de produção.

`npm run test:unit` depende do build porque verifica também o worker de vídeo compilado. `test:auth` gera o bundle em `.wrangler/phase2-test-build`, usado pelos testes de autorização e pelo smoke.

## Sua própria Activity

1. Crie seu aplicativo no Discord Developer Portal e habilite Activities. Anote seu Application ID.
2. Configure os contextos de instalação necessários. No desenvolvimento, adicione seus testadores; eles precisam aceitar o convite e ativar o modo de teste. Distribuição pública é uma etapa separada.
3. Configure um redirect OAuth2, conforme o [guia de Activities](https://docs.discord.com/developers/activities/building-an-activity). O SDK conduz a autorização na Activity.
4. Edite seu `wrangler.jsonc`: escolha o nome do Worker, `DISCORD_APP_ID` e `PUBLIC_ORIGIN`. Preserve `PHASE2_ENABLED=true` para o hub autenticado. O ID público não é o Client Secret.
5. Para desenvolvimento, copie `.dev.vars.example` para `.dev.vars` e preencha suas próprias credenciais. Mantenha esse arquivo fora do Git e não compartilhe seus tokens.
6. Execute `npm run dev`. Configure o mapeamento raiz da Activity para seu endpoint HTTPS de desenvolvimento ou seu Worker publicado. A captura ocorre no navegador externo, não dentro do iframe.

O hub permanece indisponível enquanto a configuração de autenticação não estiver completa. Não desative a autorização para simular uma sala privada.

## Publicação manual

Publicar exige sua própria conta e permissões na Cloudflare. Confira o plano, as cotas e o nome do Worker antes de executar qualquer comando de deploy.

```bash
npx wrangler login
npx wrangler whoami
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
npm run build
npx wrangler deploy --dry-run
```

Somente depois de revisar o destino e a configuração, execute `npm run deploy`. A migração `prism-poc-v1` registra a classe Relay/SQLite: ao integrar a um Worker existente, preserve o histórico de migrações e não recrie classes já existentes. Configure o mapeamento raiz da Activity para o domínio publicado.

Os workflows deste repositório fazem apenas build e testes, sem secrets de produção e sem deploy. O modelo de configuração não contém o identificador da conta de produção do autor.

## Validação manual

- Entre na mesma Activity em dois clientes autorizados.
- Compartilhe uma aba e marque a opção de compartilhar áudio; cada espectador deve ativar o som.
- Confira câmera sem microfone, volume, mudo, seleção, grade e tela cheia.
- Com uma tela e três webcams, inicie outra tela: as câmeras devem parar e ambas as telas ficar limitadas a 720p/30 FPS.
- Tente entrar em outra sala, abrir uma terceira tela ou ativar webcam no modo duplo; o acesso indevido deve ser recusado.
- Encerre a segunda tela e confira que as webcams podem ser ativadas novamente.
- Confira encerramento das tracks após desconexão/logout e observe FPS, atraso e cotas durante uso prolongado.
