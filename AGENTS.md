# AGENTS.md

## Objetivo deste fork

Cópia de `alisuco/aws-cube-keys` (remote `upstream`) para estudar **CloudFront**. O projeto original continua publicado no GitHub Pages; aqui o front é servido por **S3 privado + CloudFront**.

O backend é **reutilizado** da API já implantada (`https://c6v6pgmlu0.execute-api.us-east-1.amazonaws.com`). **Não implantar `InfraStack` a partir deste fork**: isso criaria tabelas, Lambdas e uma segunda regra `OrderCreated` no barramento `default`, duplicando o processamento dos pedidos do original.

## Layout e verificação

- Não há manifest, CI, lint ou teste na raiz; `README.md` documenta a arquitetura e `PLANO.md` acompanha o progresso.
- `frontend/` é estático (HTML/CSS/JS puro, sem build). `infra/` é o único projeto npm (AWS CDK em TypeScript). Rodar comandos npm/CDK de dentro de `infra/`.
- `infra/bin/infra.ts` instancia **somente `CloudFrontStack`**. A classe `InfraStack` permanece em `infra/lib/infra-stack.ts` como referência do backend e para os testes, mas não é sintetizada nem implantada por este app.
- `frontend/assets/js/app.js` é carregado em todas as páginas; o comportamento por página é escolhido por ids do DOM e as funções `init*` rodam no `DOMContentLoaded`. Manter os caminhos relativos consistentes (`assets/...` em `index.html`, `../assets/...` em `pages/*.html`).
- De `infra/`: `npm ci`, `npm run build` (tsc), `npm test`, `npx cdk synth`, `npx cdk diff`. Foco em um teste: `npm test -- --runTestsByPath test/infra.test.ts`.
- `npx cdk deploy` altera uma conta AWS real; pedir autorização antes.

## Contrato front/API

- `app.js` chama apenas endpoints root-relative `/api/...`: `GET /api/products`, `GET /api/products/:id`, `POST /api/orders`, `GET /api/orders/:id`.
- Neste fork, `frontend/assets/js/config.js` define `window.CUBE_API_BASE_URL = window.location.origin`. Assim o navegador chama `/api/...` na mesma origem do CloudFront, e o behavior `/api/*` encaminha à API Gateway. Não depender de CORS nem de `file://`.
- O carrinho fica em `localStorage['cube_keys_cart']`; o checkout envia somente ids de produto e o servidor é dono de preços e chaves. Não tornar preço do cliente autoritativo.
- Checkout é assíncrono: `POST /api/orders` devolve `orderId`/`PENDING`; a UI consulta `GET /api/orders/{id}` a cada 2s, no máximo 20 tentativas.

## Infra/CDK

- `CloudFrontStack` (`infra/lib/cloudfront-stack.ts`) cria: bucket S3 privado (`BLOCK_ALL`), origem S3 com **OAC** (`S3BucketOrigin.withOriginAccessControl`), `Distribution` com `defaultRootObject: 'index.html'`, behavior padrão para o bucket e behavior `/api/*` para um `HttpOrigin` apontando à API implantada.
- O behavior `/api/*` usa `CACHING_DISABLED`, `ALLOW_ALL`, `CACHE_GET_HEAD` e `ALL_VIEWER_EXCEPT_HOST_HEADER` para repassar método, headers, query string e body sem repassar o Host do CloudFront.
- `BucketDeployment` publica `frontend/` no bucket e invalida `/*` na distribution após cada deploy.
- A URL da API vem do contexto `apiBaseUrl` em `infra/cdk.json`; pode ser sobrescrita com `npx cdk synth -c apiBaseUrl=https://...`.
- Seguir o workflow de documentação de `infra/AGENTS.md` antes de escrever constructs (comandos Unix lá precisam ser traduzidos para PowerShell).
- O stack não define `env`; isso é suficiente para S3/CloudFront, mas context lookups dependentes de conta/região exigiriam `env` em `bin/infra.ts`.

## Arquivos gerados

- `node_modules/`, `.env`, `infra/cdk.out/` e `infra/**/*.js`/`*.d.ts` gerados são ignorados; `infra/jest.config.js` é a exceção JS intencional. Não editar `cdk.out/` manualmente.
