# Segurança

Para relatar uma possível falha, entre em contato por **hevelenaraujo@gmail.com** ou pelo Discord **.maximo_h**. Evite publicar credenciais, dados pessoais ou instruções de exploração em issues públicas.

## Limites atuais

- O Relay processa a mídia; não há garantia de criptografia ponta a ponta.
- O aplicativo não grava transmissões, mas destinatários podem capturar o conteúdo por outros meios.
- O servidor guarda dados de identidade e sessão, metadados de sala e logs de operação.
- A participação é revalidada periodicamente e pode haver atraso até a revogação por saída da Activity. O logout pelo aplicativo revoga seus transmissores vinculados.
- Os limites por conexão e sala não cobrem todas as formas de abuso. É preciso acompanhar o consumo e as cotas da conta.
- O fluxo legado sem autenticação existe para compatibilidade e testes. Não utilize `PHASE2_ENABLED=false` como uma sala privada em produção.

## Dependências

Na verificação de **28/12/2026**, `npm audit` relatou dois alertas de severidade alta em `zod` e `@discord/embedded-app-sdk`, relacionados ao [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), sem correção automática indicada. O SDK instalado depende de Zod 3. Não foi forçada uma troca incompatível para Zod 4.

Os testes verificam o funcionamento do aplicativo, mas não cobrem todas as falhas de segurança. Consulte `npm audit` e acompanhe as atualizações do SDK antes de ampliar a distribuição ou tratar conteúdo sensível.

## Credenciais e configuração

O repositório publica apenas `wrangler.example.jsonc` e `.dev.vars.example`. A configuração de produção, arquivos de credenciais, estado local, dependências, builds e backups estão ignorados. O Application ID e o domínio público não são segredos; Client Secret, token de bot e tokens de sessão são.

Os testes de integração usam credenciais fictícias e não contatam o Discord real. O CI não usa secrets de produção e não faz deploy.
