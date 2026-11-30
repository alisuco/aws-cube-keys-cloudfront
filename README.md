# Cube Keys — versão CloudFront (fork)

Fork de `alisuco/aws-cube-keys` criado para estudar **CloudFront**. O projeto original continua funcionando no GitHub Pages; aqui o front é servido por um bucket S3 **privado** através de uma distribuição CloudFront com **OAC**, e as chamadas `/api/*` são encaminhadas para a API Gateway **já implantada** no projeto original.

> Status: stack do fork implementada e validada com `npm run build`, `npm test` (15 testes) e `npx cdk synth`. Deploy ainda não autorizado.

## Arquitetura

```mermaid
flowchart TD
    U[Usuário] --> CF[CloudFront<br/>dXXX.cloudfront.net]
    CF -->|/\*| S3[(S3 privado<br/>OAC)]
    CF -->|/api/\*| API[API Gateway HTTP<br/>projeto original]

    API --> LP[Lambda Products]
    API --> LO[Lambda Orders]
    LP --> DDBP[(DynamoDB Products)]
    LO --> DDBO[(DynamoDB Orders)]
    LO -->|OrderCreated| EB[EventBridge]
    EB --> LC[Lambda Processor]
    LC --> DDBO
    LC --> SES[SES opcional]
```

Decisões principais:

- **Backend reutilizado**: não implantar a classe `InfraStack` a partir deste fork. O `bin/infra.ts` instancia somente `CloudFrontStack`; `InfraStack` fica no repositório apenas como referência/teste do backend.
- O bucket S3 usa `BlockPublicAccess.BLOCK_ALL`. O acesso de leitura é concedido somente à distribuição via OAC criado por `S3BucketOrigin.withOriginAccessControl()`.
- `frontend/assets/js/config.js` define `window.CUBE_API_BASE_URL = window.location.origin`. O navegador chama `/api/products`, `/api/orders` etc. na **mesma origem** do CloudFront — não dependemos de CORS.
- O behavior `/api/*` aponta para um `HttpOrigin` com o domínio da API implantada. Usa `CACHING_DISABLED`, `ALLOW_ALL`, `CACHE_GET_HEAD` e `ALL_VIEWER_EXCEPT_HOST_HEADER` para repassar método, headers, query string e body sem repassar o `Host` do CloudFront.
- `BucketDeployment` publica o conteúdo de `frontend/` e invalida `/*` na distribuição após cada deploy.
- A URL base da API fica no contexto `apiBaseUrl` de `infra/cdk.json` e pode ser sobrescrita com `-c apiBaseUrl=https://...`.
- Não há GitHub Pages, S3 público, domínio customizado nem certificado neste fork.

## Diferenças em relação ao original

| Item | Original (`aws-cube-keys`) | Fork (`aws-cube-keys-cloudfront`) |
| --- | --- | --- |
| Front | GitHub Pages | S3 privado + CloudFront com OAC |
| Chamadas à API | Cross-origin, com CORS para `alisuco.github.io` | Mesma origem, via behavior `/api/*` |
| `config.js` | URL absoluta da API | `window.location.origin` |
| Backend | Implantado pelo `InfraStack` | Reutilizado; não é implantado aqui |
| Cache/invalidação | Não se aplica | `BucketDeployment` invalida `/*` |

## Rotas da API (inalteradas)

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/products` | Lista o catálogo. |
| `GET` | `/api/products/{id}` | Retorna um produto. |
| `POST` | `/api/orders` | Cria pedido `PENDING` e publica o evento. |
| `GET` | `/api/orders/{orderId}` | Consulta status e chaves do pedido. |

O `POST /api/orders` recebe apenas IDs de produto; preços e chaves são definidos no servidor.

## Estrutura do repositório

- `frontend/` — site estático; publicado no S3 pelo `BucketDeployment`.
- `frontend/assets/js/config.js` — usa `window.location.origin`.
- `frontend/data/products.json` — catálogo de origem do seed no projeto original.
- `infra/lib/cloudfront-stack.ts` — bucket, OAC, distribuição e behavior `/api/*`.
- `infra/lib/infra-stack.ts` — backend do projeto original (referência/teste; não implantado aqui).
- `infra/bin/infra.ts` — entrypoint; cria somente `CloudFrontStack`.
- `PLANO.md`, `AGENTS.md` — progresso e orientações das sessões.

## Pré-requisitos

- Node.js e npm.
- AWS CLI autenticada na conta/região onde a API original está implantada.
- CDK bootstrap feito nessa conta/região.

## Como validar e implantar

Todos os comandos abaixo são executados de dentro de `infra/`:

```powershell
npm ci
npm run build
npm test
npx cdk synth
npx cdk diff
npx cdk deploy CloudFrontStack
```

`npx cdk diff` e `npx cdk deploy` precisam de credenciais AWS resolvidas. No ambiente onde esta documentação foi escrita o `diff` não rodou por falta de conta AWS configurada; o `synth` e os testes passaram normalmente.

`npx cdk deploy CloudFrontStack` altera uma conta AWS real e exige autorização explícita. Após o deploy, copie o valor do Output `DistributionUrl` para acessar a loja.

## Execução local do front

Abrir `index.html` com `file://` ou servi-lo em `http://localhost` não carrega o catálogo, porque `config.js` usa `window.location.origin` e não há behavior `/api/*` nesses casos. Para testar localmente, aponte `config.js` temporariamente para a URL absoluta da API ou use um proxy local que encaminhe `/api/*` à API implantada.
