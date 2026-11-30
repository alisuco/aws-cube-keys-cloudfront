# Plano de execução — fork CloudFront

Documento de apoio para acompanhar o progresso deste fork. Ele não altera o projeto por si só.

Progresso: stack CloudFront implementada; build, testes e synth validados. Deploy pendente de autorização.

## Regra de trabalho

- Nenhum arquivo é alterado e nenhum deploy é feito sem autorização explícita.
- Antes de cada etapa: descrevo o que será mudado, você aprova, eu executo e depois validamos.
- Sempre que fizer sentido, a etapa termina com `npm run build`, `npm test` e `npx cdk synth`, de dentro de `infra/`.
- `npx cdk deploy CloudFrontStack` só depois de autorização específica, porque muda uma conta AWS real.

## Contexto verificado

- Fork criado em `https://github.com/alisuco/aws-cube-keys-cloudfront`, com `upstream` apontando para `alisuco/aws-cube-keys`.
- O projeto original está concluído e publicado em `https://alisuco.github.io/aws-cube-keys/`, com backend serverless implantado.
- A SCP que antes negava `cloudfront:CreateOriginAccessControl` foi liberada, permitindo OAC.
- O backend atual responde em `https://c6v6pgmlu0.execute-api.us-east-1.amazonaws.com`; as rotas e o CORS permanecem como no original.
- O vídeo explicativo (~36 MB) continua em `frontend/assets/video/` e agora será servido pelo CloudFront.
- O workflow de GitHub Pages foi removido deste fork.

## Decisões

- Reutilizar a API implantada; **não** implantar `InfraStack` a partir do fork (evita tabelas duplicadas e uma segunda regra `OrderCreated` no barramento `default`).
- `CloudFrontStack` com bucket S3 privado (`BLOCK_ALL`), OAC gerado por `S3BucketOrigin.withOriginAccessControl()` e `defaultRootObject: 'index.html'`.
- Behavior adicional `/api/*` com `HttpOrigin` para a API, `CACHING_DISABLED`, `ALLOW_ALL`, `CACHE_GET_HEAD` e `ALL_VIEWER_EXCEPT_HOST_HEADER`.
- Front chama `/api/...` na mesma origem: `config.js` usa `window.location.origin`; CORS deixa de ser necessário.
- `BucketDeployment` com `distributionPaths: ['/*']` para publicar e invalidar o cache.
- URL da API em `infra/cdk.json` (`context.apiBaseUrl`), sobrescrevível com `-c apiBaseUrl=...`.
- Sem domínio customizado, certificado, S3 público ou Pages neste fork.

## Etapas

### Etapa 1 — Fork e remotes (concluída)

- Repo vazio criado no GitHub, histórico de `main` enviado e clone feito ao lado do original.
- `origin` = fork; `upstream` = `alisuco/aws-cube-keys`.

### Etapa 2 — Documentação e contrato (concluída)

- `AGENTS.md`, `README.md` e `PLANO.md` reescritos para a arquitetura CloudFront.
- `frontend/assets/js/config.js` passou a usar `window.location.origin`.

### Etapa 3 — CloudFrontStack (concluída)

- `infra/lib/cloudfront-stack.ts` criado com bucket, OAC, distribuição, behaviors e `BucketDeployment`.
- `infra/bin/infra.ts` passou a instanciar somente `CloudFrontStack`, lendo `apiBaseUrl` do contexto.
- `infra/cdk.json` recebeu o contexto `apiBaseUrl`.
- Seguido o workflow de `infra/AGENTS.md`: cabeçalhos dos READMEs de `aws-s3`, `aws-s3-deployment`, `aws-cloudfront` e `aws-cloudfront-origins` listados antes da leitura das seções usadas.

### Etapa 4 — Testes (concluída)

- Adicionados 5 testes para `CloudFrontStack`: bucket privado/OAC, `DefaultRootObject`, behavior `/api/*`, `BucketDeployment` e Output `DistributionUrl`.
- Total: 15 testes passando.

### Etapa 5 — Validação local (parcial)

- `npm run build`: OK.
- `npm test`: 15/15 OK.
- `npx cdk synth`: OK; template contém somente `CloudFrontStack`.
- `npx cdk diff`: não executado neste ambiente por falta de conta AWS resolvida nas credenciais. Deve ser rodado no terminal com AWS CLI autenticada.

### Etapa 6 — Deploy (pendente)

- `npx cdk deploy CloudFrontStack` somente após autorização explícita.
- Conferir no output: `DistributionUrl`.

### Etapa 7 — Validação final (pendente)

- Abrir `DistributionUrl`, conferir catálogo, carrinho e checkout de ponta a ponta.
- Confirmar no CloudFront que `/*` veio do S3 e `/api/*` da API Gateway.
- Comparar com a versão GitHub Pages do original para a apresentação.

## Checklist

- [x] Fork criado e histórico preservado.
- [x] Backend reutilizado sem duplicação.
- [x] S3 privado + OAC.
- [x] Behavior `/api/*` para a API implantada.
- [x] Deploy do front com invalidação de cache.
- [x] Testes e synth validados.
- [ ] `cdk diff` com credenciais AWS.
- [ ] Deploy autorizado e executado.
- [ ] Checkout validado na URL da distribution.
