# Cube Keys — E-commerce Serverless na AWS

Projeto desenvolvido para o **Desafio 1 do Bootcamp**: publicação de uma loja headless na AWS com arquitetura serverless, back-end orientado a eventos e infraestrutura definida como código (AWS CDK).

## Entregáveis

| Item | Link / Referência |
| --- | --- |
| Repositório GitHub | [alisuco/aws-cube-keys-cloudfront](https://github.com/alisuco/aws-cube-keys-cloudfront) |
| URL pública da loja | [https://d310jkdyqbxbbb.cloudfront.net](https://d310jkdyqbxbbb.cloudfront.net) |
| Diagrama de arquitetura | Seção [Arquitetura](#arquitetura) abaixo |
| Documentação | Este README |

## Visão Geral

O **Cube Keys** é uma loja de chaves digitais de jogos. O front-end é estático (HTML, CSS e JavaScript) e servido por Amazon S3 privado atrás de uma distribuição CloudFront com Origin Access Control (OAC). As chamadas de API seguem pela mesma origem do CloudFront no caminho `/api/*`, que encaminha as requisições para a API HTTP.

A autenticação de usuários é realizada com Amazon Cognito User Pool. O processamento de pedidos é assíncrono e orientado a eventos: a criação do pedido publica um evento no EventBridge, que aciona uma Lambda processadora responsável por gerar as chaves e enviar o e-mail ao cliente via SES.

Toda a infraestrutura (front-end, autenticação e back-end) é definida como código neste repositório e pode ser implantada do zero em uma conta AWS limpa com um único comando CDK.

## Arquitetura

```mermaid
flowchart LR
    U[Usuário / Navegador]

    subgraph EDGE[Entrega e Front-end - CloudFrontStack]
        CF[Amazon CloudFront<br/>Distribution]
        S3[(Amazon S3<br/>Bucket privado)]
        OAC[Origin Access Control]
        CF -->|Default behavior /*| OAC --> S3
    end

    subgraph AUTH[Autenticação - CloudFrontStack]
        COG[Amazon Cognito<br/>User Pool + App Client]
    end

    subgraph BACKEND[Backend Serverless - InfraStack]
        API[Amazon API Gateway<br/>HTTP API]
        LP[Lambda<br/>Products]
        LO[Lambda<br/>Orders]
        LSeed[Lambda<br/>Seed Products]
        DBP[(DynamoDB<br/>Products)]
        DBO[(DynamoDB<br/>Orders)]
        EB[Amazon EventBridge<br/>Default bus]
        RULE[Rule<br/>OrderCreated]
        LPR[Lambda<br/>Processor]
    end

    SES[Amazon SES]

    U -->|HTTPS| CF
    U -->|Sign up / Sign in / Confirm| COG
    COG -->|E-mail de verificação| U

    CF -->|/api/*| API
    API -->|GET /api/products*| LP --> DBP
    API -->|POST/GET /api/orders*| LO
    LO --> DBP
    LO --> DBO
    LO -->|PutEvents: OrderCreated| EB --> RULE --> LPR
    LPR -->|Atualiza status e chaves| DBO
    LPR -->|Envia chaves do pedido| SES
    LSeed -->|Seed inicial| DBP
```

## Componentes e Responsabilidades

| Componente | Responsabilidade | Stack |
| --- | --- | --- |
| Amazon CloudFront | Distribui o front-end, aplica HTTPS e roteia `/api/*` para a API | `CloudFrontStack` |
| Amazon S3 | Armazena os arquivos estáticos do front-end em bucket privado | `CloudFrontStack` |
| Origin Access Control (OAC) | Restringe o acesso ao S3 apenas à distribuição CloudFront | `CloudFrontStack` |
| Amazon Cognito User Pool | Cadastro, login, confirmação de e-mail e emissão de tokens JWT | `CloudFrontStack` |
| BucketDeployment (CDK) | Publica o front-end e injeta `config.js` com IDs do Cognito dinamicamente | `CloudFrontStack` |
| Amazon API Gateway HTTP | Exposição das rotas `/api/products` e `/api/orders` | `InfraStack` |
| AWS Lambda (Products) | Leitura do catálogo de produtos | `InfraStack` |
| AWS Lambda (Orders) | Criação e consulta de pedidos; publicação de evento `OrderCreated` | `InfraStack` |
| AWS Lambda (Processor) | Consumo do evento, geração de chaves, atualização do pedido e envio por e-mail | `InfraStack` |
| AWS Lambda (Seed) | Popula a tabela de produtos no primeiro deploy via Custom Resource | `InfraStack` |
| Amazon DynamoDB | Persistência de produtos e pedidos | `InfraStack` |
| Amazon EventBridge | Barramento de eventos para desacoplamento do fluxo de pedidos | `InfraStack` |
| Amazon SES | Envio de e-mails com chaves dos pedidos (Processor) | Conta AWS / `InfraStack` |
| AWS CDK (TypeScript) | Definição e deploy da infraestrutura como código | `infra/` |

## Decisões de Arquitetura

- **Deploy único do zero**: o `infra/bin/infra.ts` instancia `InfraStack` e `CloudFrontStack`. A URL da API gerada pelo `InfraStack` é injetada automaticamente no `CloudFrontStack`, permitindo recriar todo o projeto em uma conta AWS limpa com `npx cdk deploy --all`.
- **Configuração automática do front-end**: o `BucketDeployment` gera o `assets/js/config.js` dinamicamente no deploy com a região, `userPoolId` e `clientId` do Cognito criados pela stack, eliminando configuração manual.
- **Mesma origem para front-end e API**: o front-end usa `window.location.origin` como base da API. O CloudFront encaminha `/api/*` para a API Gateway, eliminando a necessidade de CORS no navegador.
- **S3 privado com OAC**: o bucket não é público; o acesso de leitura é concedido somente à distribuição CloudFront.
- **Processamento assíncrono de pedidos**: o checkout cria um pedido com status `PENDING` e publica `OrderCreated`. A Lambda processadora consome o evento, gera as chaves, atualiza o pedido para `COMPLETED` e envia e-mail via SES.
- **Autenticação gerenciada**: o Cognito cuida do cadastro, confirmação por e-mail e tokens JWT, reduzindo a complexidade de implementar autenticação manual.

## Fluxo do Pedido

1. O usuário navega pelo catálogo servido pelo CloudFront/S3.
2. O usuário cria conta e confirma o e-mail com código de verificação (Cognito).
3. Após login, o usuário adiciona produtos ao carrinho e finaliza o checkout.
4. O front-end envia `POST /api/orders` com os IDs dos produtos e o token JWT no header `Authorization`.
5. A Lambda de pedidos valida os dados, consulta preços no DynamoDB, grava o pedido como `PENDING` e publica o evento `OrderCreated` no EventBridge.
6. A regra do EventBridge aciona a Lambda processadora.
7. A processadora gera as chaves, atualiza o pedido para `COMPLETED` no DynamoDB e envia as chaves por e-mail via SES.
8. O front-end consulta `GET /api/orders/{orderId}` até receber o status final.

## Estrutura do Repositório

```text
.
├── frontend/                      # Aplicação estática (HTML/CSS/JS)
│   ├── assets/
│   │   ├── css/style.css
│   │   └── js/
│   │       ├── app.js             # Lógica do front-end e integração com API/Cognito
│   │       └── config.js          # Config base (sobrescrita dinamicamente no deploy)
│   └── pages/
│       ├── cadastro.html
│       ├── carrinho.html
│       ├── checkout.html
│       ├── como-fiz.html
│       ├── confirmar.html
│       ├── login.html
│       └── produto.html
├── infra/                         # AWS CDK (TypeScript)
│   ├── bin/infra.ts               # Entry point: instancia InfraStack + CloudFrontStack
│   ├── lib/
│   │   ├── cloudfront-stack.ts    # S3, OAC, CloudFront, Cognito, BucketDeployment
│   │   ├── infra-stack.ts         # Backend: DynamoDB, Lambdas, API Gateway, EventBridge
│   │   └── lambdas/               # Código das Lambdas (products, orders, processor, seed)
│   ├── test/infra.test.ts         # Testes de infraestrutura com Jest
│   ├── cdk.json                   # Configuração do CDK
│   └── package.json
├── PLANO.md
└── README.md
```

## Pré-requisitos

- Node.js 20+ e npm
- AWS CLI configurada com credenciais válidas
- Conta AWS com permissões para CloudFront, S3, Cognito, DynamoDB, Lambda, API Gateway, EventBridge, IAM e CloudFormation
- CDK bootstrap realizado na conta/região de destino (`us-east-1`)

## Como Executar e Implantar

Todos os comandos de infraestrutura devem ser executados a partir do diretório `infra/`.

```powershell
cd infra
npm ci
npm run build
npm test
npx cdk synth
```

Para implantar **toda a infraestrutura do zero** (backend + front-end):

```powershell
npx cdk deploy --all
```

O CDK cria primeiro a `InfraStack` (backend) e depois a `CloudFrontStack` (front-end), injetando automaticamente a URL da API e os IDs do Cognito. Ao final, o output `DistributionUrl` informa a URL pública da loja.

Para atualizações posteriores, o mesmo comando pode ser usado; o CloudFormation aplica apenas as diferenças:

```powershell
npx cdk diff
npx cdk deploy --all
```

## Configuração

| Configuração | Local | Descrição |
| --- | --- | --- |
| `CUBE_API_BASE_URL` | `frontend/assets/js/config.js` (gerado no deploy) | Base da API no front-end; usa `window.location.origin` |
| `CUBE_COGNITO_CONFIG` | `frontend/assets/js/config.js` (gerado no deploy) | `region`, `userPoolId` e `clientId` injetados pelo CDK |
| `SENDER_EMAIL` | Variável de ambiente da Lambda Processor | Remetente verificado no SES para envio de chaves (opcional/configurável) |

## Validação

A validação local do projeto foi realizada com:

```powershell
cd infra
npm run build   # compilação TypeScript
npm test        # 15 testes passando
npx cdk synth   # templates CloudFormation gerados com sucesso
```

## Observações

- O `config.js` versionado no repositório serve como referência local; no deploy, o CDK gera e sobrescreve esse arquivo no S3 com os IDs reais do Cognito criado na stack.
- O envio de e-mails via SES depende de identidade verificada e das configurações da conta SES (sandbox/produção) na região `us-east-1`. A verificação de conta do Cognito usa o e-mail nativo do Cognito.
- O front-end depende da mesma origem do CloudFront para acessar `/api/*`. Abrir `index.html` diretamente via `file://` não é suportado para o fluxo completo.
- Em deploys futuros na mesma conta, o CDK atualiza apenas os recursos alterados (sem duplicação).
