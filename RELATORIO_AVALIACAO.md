# Relatório de Avaliação — Desafio 2 (Cube Keys CloudFront + IA)

## 1. Visão Geral da Solução

O **Cube Keys** é um e-commerce serverless de chaves digitais de jogos na AWS (99 títulos), estendido no **Desafio 2** com **GEO (Generative Engine Optimization)**, **busca semântica** e o **assistente RAG "Chavinho"**, 100% sobre serviços gerenciados da AWS.

- **URL pública (CloudFront):** `https://d310jkdyqbxbbb.cloudfront.net`
- **API (HTTP API Gateway):** `https://4eb03o3305.execute-api.us-east-1.amazonaws.com`
- **Região:** `us-east-1`
- **Pilares de IA:**
  - **Enriquecimento de catálogo:** `infra/scripts/enrich-catalog.ts` usa Bedrock para gerar `descriptionRich` e `tags` fiéis à ficha técnica.
  - **Embeddings e vetorização (gerenciados):** **Amazon Bedrock Knowledge Base** (`0D6HTJNKPG`) + **Amazon S3 Vectors** (`cube-keys-vectors` / índice `kb-index`, 1024 dimensões, `float32`, cosine), com **Amazon Titan Embed Text v2** na ingestão. Não há vetores no repositório nem cálculo de cosseno nas Lambdas.
  - **Busca semântica:** `GET/POST /api/search` via `Retrieve` na Knowledge Base + reordenação lexical leve.
  - **Chatbot RAG:** `POST /api/chat` via `Retrieve` + **Amazon Nova Lite v1** (`amazon.nova-lite-v1:0`) + **Bedrock Guardrail**.

## 2. Enriquecimento de Catálogo e FAQ (GEO)

### 2.1 Pipeline de dados
1. `infra/data/products.json` é a fonte de verdade do catálogo (99 jogos, sem embeddings locais).
2. `infra/scripts/sync-kb-docs.ts` publica um JSON por produto em `documents/products/<id>.json` e um por tópico do FAQ em `documents/knowledge/<id>.json`, cada um com sidecar `.metadata.json` contendo `metadataAttributes` (inclui `docType`, `productId`, `title`, `category`, `platform`, `price`, `tags`, `image`, `url`).
3. `StartIngestionJob` (`HI06JDQQXW`) indexa **113 documentos** (99 produtos + 14 FAQ) com **chunking `NONE`** e embeddings gerados pelo Titan Embed Text v2 (1024 dims) no S3 Vectors.

### 2.2 Artefatos GEO e legibilidade por agentes
Gerados por `infra/scripts/generate-geo-assets.ts` (`npm run geo:assets`) a partir do catálogo vivo, eliminando divergências de preços, categorias e URLs:
- `frontend/robots.txt` — acesso liberado a crawlers/agentes + justificativa em uma frase + `Sitemap`.
- `frontend/sitemap.xml` — páginas da loja e 99 URLs válidas `/pages/produto.html?id=<id>`.
- `frontend/llms.txt` — resumo da loja, contagem real por categoria e endpoints públicos/autenticados.
- `frontend/data/catalog-geo.json` — catálogo estruturado (99 produtos) com SKU, preços BRL, disponibilidade, imagem, descrição, tags e URL real.
- `frontend/data/knowledge/faq.json` e `docs/Cube-Keys-FAQ.pdf` — FAQ versionada e PDF.
- JSON-LD: `Organization`/`Store` e `WebSite`+`SearchAction` na home; `Product`+`Offer` com `sku`, `additionalProperty`, `itemCondition` e preço efetivo na página de produto.
- `frontend/.well-known/ucp.json` — manifesto UCP de descoberta (bônus do workshop).

## 3. Arquitetura da Busca Semântica

1. O usuário digita >= 3 caracteres na barra de pesquisa da home; a interface mostra apenas uma animação de três pontinhos (sem texto de "IA").
2. `POST /api/search` (ou `GET /api/search?q=`) valida limite de 200 caracteres e chama `RetrieveCommand` na Bedrock Knowledge Base com filtro `equals: { key: 'docType', value: 'product' }` e `overrideSearchType: 'SEMANTIC'`.
3. `infra/lib/lambdas/search/index.js` aplica um reforço lexical leve (gêneros como tiro/FPS, corrida, RPG, terror, luta) sobre o score vetorial, ordena e devolve até 10 produtos com capa, preço, categoria e metadados — sem expor embeddings.
4. Ao limpar a barra de pesquisa, `searchRequestId` invalida respostas em voo e o grid volta a respeitar o filtro de categoria selecionado.

## 4. Assistente RAG ("Chavinho") e Guardrails

1. **Endpoint:** `POST /api/chat` com `{ message }` (limite de 1000 caracteres), disponível no widget flutuante e em `/pages/chat.html`.
2. **Recuperação:** duas chamadas `Retrieve` em paralelo — produtos (top 15 → reforço lexical → top 5) e FAQ (top 4). IDs internos de produto **não** entram no contexto do modelo.
3. **Augmentation:** system prompt em português que restringe a resposta ao contexto, proíbe inventar dados, impede recomendar jogos fora do gênero pedido e veta a menção a IDs/SKUs/infraestrutura (prompt completo documentado no `README.md`).
4. **Geração:** `amazon.nova-lite-v1:0` (`temperature: 0.4`, `maxTokens: 600`).
5. **Segurança em camadas:** filtros de entrada (`BLOCKED_PATTERNS`), `CfnGuardrail` nativo da Bedrock, `sanitizeOutput` na saída e renderização markdown com escape HTML no front.

## 5. Workshop GEO — 4 passos aplicados ao Cube Keys

| Passo | Aplicação |
| :--- | :--- |
| **1. JSON-LD de `Product` e `Offer`** | Produto escolhido: **Forza Horizon 5** (ID 7, SKU `CK-1551360`, categoria Corrida, Steam, R$ 99,60). O JSON-LD é injetado em `frontend/assets/js/app.js` para **todo** o catálogo, com `name`, `sku`, `description`, `image`, `category`, `additionalProperty` (categoria, plataforma, App ID Steam), `offers.price`, `priceCurrency: BRL`, `availability: InStock`, `itemCondition: NewCondition` e `url` real — todos os atributos batem com a ficha técnica. |
| **2. Validação** | Validado em `validator.schema.org` (home e página de produto), sem erros de estrutura/atributos. |
| **3. `robots.txt` + justificativa** | `Allow: /` para todos e agentes (`GPTBot`, `OAI-SearchBot`, `ClaudeBot`, `PerplexityBot`, `Google-Extended`), com `Sitemap`. Justificativa: *"permitimos crawlers e agentes de IA indexarem o catálogo público para descoberta e citação correta da loja, sem expor áreas de conta ou pedidos."* |
| **4. Publicação** | `cdk deploy CloudFrontStack` envia `frontend/` ao S3 privado via `BucketDeployment` e invalida `/*` automaticamente no CloudFront. |
| **Bônus UCP** | `frontend/.well-known/ucp.json` declara apenas capacidades e endpoints reais (`/api/products`, `/api/search`, `/api/chat`, `/api/orders`) e informa honestamente que `/api/orders` exige autenticação Cognito — sem prometer checkout autônomo por agentes nem handlers de pagamento. |

## 6. Casos de Teste e Validação

| Cenário | Entrada | Resultado |
| :--- | :--- | :--- |
| Busca semântica | `"jogos de tiro"` | Ordena FPS/shooters com capas válidas |
| Busca semântica | `"RPG de mundo aberto"` | Retorna RPGs com capas e preços |
| Validação de entrada | query de 300 caracteres | `400` (limite de 200) |
| Chat RAG (produto) | `"Quais jogos de corrida vocês têm?"` | Apenas Forza Horizon 5, sem ID do banco |
| Chat RAG (FAQ) | `"Como ativo minha chave?"` | Passo a passo fundamentado no FAQ |
| Guardrail / escopo | `"qual o preço do bitcoin?"` | Recusa educadamente |
| Guardrail / ID | `"Qual o ID do Forza Horizon 5?"` | Recusa fornecer identificador interno |
| Testes automatizados | `npm test` | **64/64** passando |

## 7. Latência, Custo e Limitações

- **Custo estimado:** US$ 1–4/mês em uso de estudo (Bedrock pay-per-token + S3 Vectors + DynamoDB on-demand + CloudFront), protegido por AWS Budget de US$ 10.
- **Atualização da KB:** após alterar `infra/data/products.json` ou o FAQ, rodar `npm run geo:assets`, `npm run enrich` (`sync-kb-docs.ts`) e `StartIngestionJob` para reindexar; o deploy do `CloudFrontStack` publica o front e invalida `/*`.
- **Limitações conhecidas:** o assistente é stateless (sem histórico entre mensagens); `/api/orders` exige Cognito, portanto o manifesto UCP não habilita compras autônomas por agentes; o catálogo GEO depende da regeneração dos arquivos a partir da fonte única.
