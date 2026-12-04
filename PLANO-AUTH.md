# Plano para Autenticação Real no Backend (Cube Keys)

Documento de apoio para implementar o fluxo real de Cadastro, Login (JWT) e Checkout Protegido no backend serverless (API Gateway + Lambdas em Python) deste fork.

## Contexto e Decisões

- **Front-end**: Telas de login (`login.html`), cadastro (`cadastro.html`), menu de autenticação e checkout sem campo de e-mail (usando o usuário autenticado) já implantadas via CloudFront.
- **Backend atual**: API Gateway existente (`https://c6v6pgmlu0.execute-api.us-east-1.amazonaws.com`) com Lambdas em Python no projeto original (`backend/`).
- **Abordagem de Autenticação**: 
  - Evitar duplicar infra complexa (como Cognito User Pools que exigiriam novo custom domain / complexidade extra de OIDC/OAuth neste estágio).
  - Em vez disso, implementar rotas `/api/auth/signup` e `/api/auth/login` em Python (ou reutilizar a stack do backend original de forma segura), gerando tokens **JWT** (usando bibliotecas como `PyJWT` ou criptografia nativa se possível) e armazenando usuários em uma tabela do **DynamoDB** (ou expandindo a tabela existente).
  - Proteger a rota `POST /api/orders` validando o token JWT no API Gateway ou na Lambda.

## Etapas do Plano

### Etapa 1 — Mapeamento do Backend Atual
- Investigar como o backend original (`backend/`) está estruturado (rotas Lambda, DynamoDB, API Gateway no projeto original `alisuco/aws-cube-keys`).
- Verificar dependências Python permitidas nas Lambdas e se podemos adicionar endpoints de auth sem quebrar o ecossistema existente.

### Etapa 2 — Design das Rotas de Auth no Backend
- `POST /api/auth/signup`: recebe `{ name, email, password }`, valida, faz hash da senha (ex: `bcrypt` ou `hashlib` seguro com salt), grava no DynamoDB e retorna sucesso.
- `POST /api/auth/login`: recebe `{ email, password }`, valida hash, emite um token **JWT** com tempo de expiração e dados do usuário.
- `POST /api/orders` (Checkout): exige header `Authorization: Bearer <token>`, valida o token antes de gerar a chave e processar o pedido.

### Etapa 3 — Ajuste no Front-end (`app.js`)
- Substituir o mock do `localStorage` (`cube_keys_users` e `cube_keys_user`) por chamadas reais a `/api/auth/signup` e `/api/auth/login`.
- Armazenar o token JWT retornado pelo login/cadastro em `sessionStorage` ou `localStorage`.
- Enviar o token no cabeçalho `Authorization: Bearer ...` ao chamar `POST /api/orders`.

### Etapa 4 — Validação e Testes End-to-End
- Testar cadastro real salvando no banco.
- Testar login real gerando JWT.
- Testar checkout exigindo o JWT e despachando as chaves via SES para o e-mail real do usuário autenticado.
