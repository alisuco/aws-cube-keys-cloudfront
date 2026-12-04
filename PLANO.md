# Plano de execução — Cube Keys CloudFront

## Estado atual

Projeto funcional e implantado na AWS com infraestrutura 100% definida em CDK.

- **Stacks**: `InfraStack` (backend) + `CloudFrontStack` (front-end/auth), instanciadas em `infra/bin/infra.ts`.
- **Deploy do zero**: `cd infra && npx cdk deploy --all` recria toda a infraestrutura em uma conta AWS limpa.
- **URL atual**: https://d310jkdyqbxbbb.cloudfront.net
- **Região**: `us-east-1`

## O que está implementado

- [x] Front-end estático (S3 privado + CloudFront + OAC).
- [x] Roteamento `/api/*` no CloudFront para API Gateway HTTP.
- [x] Backend serverless: DynamoDB (Products/Orders), Lambdas (Products/Orders/Processor/Seed), EventBridge.
- [x] Seed automático do catálogo no deploy via Custom Resource.
- [x] Autenticação com Amazon Cognito User Pool (cadastro, confirmação por e-mail, login).
- [x] `config.js` gerado dinamicamente no deploy com IDs do Cognito.
- [x] Testes Jest da infraestrutura (15 testes passando).
- [x] Deploy unificado com `cdk deploy --all`.

## Observações operacionais

- Não implantar deploys sem autorização explícita do usuário quando solicitado.
- A confirmação de conta Cognito usa o serviço nativo de e-mail do Cognito.
- O processamento do pedido gera as chaves e as disponibiliza na consulta do pedido (sem envio por e-mail).
