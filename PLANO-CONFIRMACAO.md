# Plano de Integração: Cognito + Amazon SES + Tela de Confirmação

Este documento detalha os passos necessários para integrar o Amazon Cognito User Pool ao nosso Amazon SES verificado e criar o fluxo de confirmação de e-mail com código de 6 dígitos no front-end.

## 1. Ajustes na Infraestrutura (CDK / `infra/lib/cloudfront-stack.ts`)

Configurar o Cognito para utilizar o SES customizado em vez do serviço padrão de e-mails do Cognito.

- **Modificações no `cognito.UserPool`**:
  - Adicionar a propriedade `email: cognito.UserPoolEmail.withSES({ fromEmail: 'alison.csilva@fellowship.aircompany.ai', fromName: 'Cube Keys' })` (verificando a sintaxe exata do construtor CDK para SES).
  - Garantir permissões de IAM necessárias (o construct do CDK para SES no Cognito costuma gerenciar a policy de envio automaticamente ou exigir permissão no SES).

## 2. Nova Página de Front-end (`frontend/pages/confirmar.html`)

Criar uma página limpa e padronizada (seguindo o mesmo estilo visual de `login.html` e `cadastro.html`).

- **Elementos da Tela**:
  - Campo de e-mail (pré-preenchido ou editável).
  - Campo para digitar o código de confirmação de 6 dígitos enviado por e-mail.
  - Botão "Confirmar Conta".
  - Botão secundário "Reenviar Código" (caso o usuário não tenha recebido).
- **Integração com `app.js`**:
  - Função `initConfirm()` que utiliza o método `cognitoUser.confirmRegistration(code, true, callback)` do SDK do Cognito.

## 3. Ajustes no Front-end (`frontend/assets/js/app.js` e `cadastro.html`)

- **Modificação no Signup (`initSignup`)**:
  - Após o sucesso do `userPool.signUp`, em vez de redirecionar para o login direto, redirecionar o usuário para `confirmar.html?email=<encoded_email>`.
- **Nova função `initConfirm()`**:
  - Capturar o e-mail da URL, validar o código digitado e, após a confirmação bem-sucedida, exibir um toast de sucesso e redirecionar para `login.html`.

## 4. Validação e Testes

- Executar `npm test`, `npm run build` e `npx cdk synth` dentro de `infra/`.
- Solicitar autorização para executar `npx cdk deploy CloudFrontStack`.
- Testar o fluxo completo de ponta a ponta na URL do CloudFront:
  1. Cadastrar um novo usuário com e-mail real.
  2. Receber o código de 6 dígitos no e-mail via SES.
  3. Inserir o código na nova tela de confirmação.
  4. Fazer login e realizar a compra com checkout protegido.
