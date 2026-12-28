# Glossário — Cube Keys

Termos canônicos do domínio. Use estes nomes em código, documentação e testes.

## Catálogo e identidade

- **Product**: item do catálogo em `ProductsTable` (`id` numérico). Campos de apresentação: `title`, `steamAppId`, `platform`, `category`, `price`, `discountPrice`, `description`, `image`, `trailer`; campos internos de IA: `descriptionRich`, `tags`, `embedding`. Fonte versionada: `infra/data/products.json` → S3 privado → `SeedProducts` → DynamoDB.
- **Preço efetivo (EffectivePrice)**: `discountPrice || price`, em BRL. Decisão do backend: o cliente envia somente IDs de produto no checkout; preços e chaves nunca vêm do navegador.
- **Cart**: estado local no navegador (`localStorage['cube_keys_cart']`) com IDs e snapshot para exibição. **Não** é fonte de preço nem de verdade comercial.
- **Customer**: identidade do comprador no Cognito. `email` do `idToken` validado é a fonte de verdade; `name` vem de `name` ou `cognito:username` do token. "Usuário"/"conta" não são entidades separadas no DynamoDB.

## Pedidos

- **Order**: registro em `OrdersTable` com `orderId` (UUID), `status` (`PENDING` → `COMPLETED`), `customer`, `paymentMethod`, `items`, `total`, `createdAt`, `updatedAt`. Criado por `POST /api/orders` e consultado por `GET /api/orders/{orderId}` (polling no front).
- **OrderItem**: linha do pedido (`productId`, `title`, `platform`, `price`) congelada no momento da compra; preço calculado a partir do `Product` no DynamoDB.
- **OrderCreated**: evento EventBridge (`source: cube.orders`, `detail-type: OrderCreated`) com `{ orderId }` no `detail`. Único contrato entre `OrdersFunction` e `ProcessorFunction`.
- **LicenseKey**: chave de ativação gerada pelo `ProcessorFunction` (`XXX-XX-XXX`) e gravada no `OrderItem`, com idempotência por `status === 'COMPLETED'`. Não confundir com `key` de objetos S3 nem com credenciais de acesso.

## IA e autenticação

- **KnowledgeEntry**: entrada do FAQ (`frontend/data/knowledge/faq.json`) com embedding Titan Embed Text v2 em `KnowledgeTable`, usada pelo RAG.
- **Chavinho**: assistente RAG exposto em `POST /api/chat` (Nova Lite + Bedrock Guardrail), com página dedicada e widget flutuante.
- **User Pool (Cognito)**: fonte única na `InfraStack` (`infra.userPoolId` / `infra.userPoolClientId`), injetada via `Ref` na `OrdersFunction` e usada na geração de `assets/js/config.js` pela `CloudFrontStack`. Não existem overrides de pool no `cdk.json`.
