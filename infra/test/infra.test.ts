import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { InfraStack } from '../lib/infra-stack';
import { CloudFrontStack } from '../lib/cloudfront-stack';

/** Lê um arquivo do asset empacotado pelo CDK durante o synth do teste. */
function readAssetFile(
  app: cdk.App,
  stack: cdk.Stack,
  assetKey: string,
  fileName: string,
): string | undefined {
  const manifestPath = path.join(app.outdir, `${stack.artifactId}.assets.json`);
  if (!fs.existsSync(manifestPath)) return undefined;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entry = manifest.files?.[assetKey];
  if (!entry) return undefined;
  const filePath = path.join(app.outdir, entry.source.path, fileName);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : undefined;
}

describe('InfraStack — catalogo', () => {
  const app = new cdk.App();
  const stack = new InfraStack(app, 'TestStack');
  const template = Template.fromStack(stack);

  test('cria a tabela Products com id numerico como chave', () => {
    template.resourceCountIs('AWS::DynamoDB::GlobalTable', 2); // Products + Orders (KnowledgeTable removida)
    template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'N' }],
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
    });
  });

  test('registra as duas rotas de leitura do catalogo', () => {
    template.resourcePropertiesCountIs(
      'AWS::ApiGatewayV2::Route',
      { RouteKey: 'GET /api/products' },
      1,
    );
    template.resourcePropertiesCountIs(
      'AWS::ApiGatewayV2::Route',
      { RouteKey: 'GET /api/products/{id}' },
      1,
    );
  });

  test('habilita CORS para o GitHub Pages', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: ['https://alisuco.github.io'],
      }),
    });
  });

  test('semeia a tabela com o catalogo do products.json lido do S3', () => {
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      TableName: Match.anyValue(),
      CatalogBucket: Match.anyValue(),
      CatalogKey: 'products.json',
    });
  });

  test('expõe a URL da API como Output', () => {
    template.hasOutput('ProductsApiUrl', {
      Value: Match.anyValue(),
      Description: 'URL da API de produtos (copiar para assets/js/config.js)',
    });
  });
});

describe('InfraStack — pedidos', () => {
  const app = new cdk.App();
  const stack = new InfraStack(app, 'OrdersTestStack');
  const template = Template.fromStack(stack);

  test('cria a tabela Orders com orderId como chave', () => {
    template.hasResourceProperties('AWS::DynamoDB::GlobalTable', {
      AttributeDefinitions: [{ AttributeName: 'orderId', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'orderId', KeyType: 'HASH' }],
      BillingMode: 'PAY_PER_REQUEST',
    });
  });

  test('registra as rotas de criacao e consulta de pedidos', () => {
    template.resourcePropertiesCountIs(
      'AWS::ApiGatewayV2::Route',
      { RouteKey: 'POST /api/orders' },
      1,
    );
    template.resourcePropertiesCountIs(
      'AWS::ApiGatewayV2::Route',
      { RouteKey: 'GET /api/orders/{orderId}' },
      1,
    );
  });

  test('concede permissao para publicar no EventBridge', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Action: 'events:PutEvents' }),
        ]),
      }),
    });
  });

  test('cria um unico User Pool e Client na InfraStack', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 1);
  });

  test('injeta o Cognito na OrdersFunction', () => {
    const orders = Object.entries(template.findResources('AWS::Lambda::Function'))
      .filter(([, fn]: any) => fn.Properties?.Environment?.Variables?.COGNITO_USER_POOL_ID);
    expect(orders).toHaveLength(1);
    const env = (orders[0][1] as any).Properties.Environment.Variables;
    expect(env.COGNITO_USER_POOL_ID).toEqual({ Ref: expect.stringMatching(/CubeKeysUserPool/) });
    expect(env.COGNITO_CLIENT_ID).toEqual({ Ref: expect.stringMatching(/CubeKeysUserPoolClient/) });
  });

  test('empacota jose no bundle da OrdersFunction (nao deixa require externo)', () => {
    const orders = Object.entries(template.findResources('AWS::Lambda::Function'))
      .filter(([, fn]: any) => fn.Properties?.Environment?.Variables?.COGNITO_USER_POOL_ID);
    expect(orders).toHaveLength(1);
    const s3Key: string = (orders[0][1] as any).Properties.Code.S3Key;
    const assetKey = s3Key.replace(/\.zip$/, '');
    const bundle = readAssetFile(app, stack, assetKey, 'index.js');
    expect(bundle).toBeDefined();

    const source = fs.readFileSync(
      path.join(__dirname, '..', 'lib', 'lambdas', 'orders', 'index.js'),
      'utf8',
    );
    if (source.includes("require('jose')")) {
      expect(bundle).not.toMatch(/require\(['"]jose['"]\)/);
      expect(bundle).toContain('createRemoteJWKSet');
      expect(bundle!.length).toBeGreaterThan(20_000);
    }
  });
});

describe('InfraStack — processador', () => {
  const app = new cdk.App();
  const stack = new InfraStack(app, 'ProcessorTestStack');
  const template = Template.fromStack(stack);

  test('cria regra que filtra OrderCreated', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: {
        source: ['cube.orders'],
        'detail-type': ['OrderCreated'],
      },
    });
  });

  test('processor tem permissao SES restrita ao remetente verificado', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const sesStatements = Object.values(policies)
      .flatMap((policy: any) => policy.Properties.PolicyDocument.Statement)
      .filter((stmt: any) => String(stmt.Action).includes('ses:SendEmail'));
    expect(sesStatements).toHaveLength(1);
    expect(JSON.stringify(sesStatements[0].Resource)).toContain(
      'arn:aws:ses:',
    );
    expect(JSON.stringify(sesStatements[0].Resource)).toContain(
      ':identity/alison.csilva@fellowship.aircompany.ai',
    );
    expect(sesStatements[0].Condition).toBeUndefined();
  });
});

describe('InfraStack — observabilidade e resiliencia (P2)', () => {
  const app = new cdk.App();
  const stack = new InfraStack(app, 'ObsTestStack');
  const template = Template.fromStack(stack);

  test('cria DLQ para eventos de pedido e a associa ao target da regra', () => {
    template.resourceCountIs('AWS::SQS::Queue', 1);
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'cube-order-events-dlq',
    });
    const rules = Object.values(template.findResources('AWS::Events::Rule'));
    const orderRule: any = rules.find((r: any) =>
      JSON.stringify(r.Properties?.EventPattern?.source ?? []).includes('cube.orders'),
    );
    expect(orderRule).toBeDefined();
    const target = orderRule.Properties.Targets[0];
    expect(target.RetryPolicy.MaximumRetryAttempts).toBe(2);
    expect(target.DeadLetterConfig.Arn).toBeDefined();
  });

  test('cria alarmes de erros para Lambdas e API 5xx', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 3);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: 'Errors',
      Namespace: 'AWS/Lambda',
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      MetricName: '5xx',
      Namespace: 'AWS/ApiGateway',
    });
  });

  test('cria budget mensal com alerta por email', () => {
    template.resourceCountIs('AWS::Budgets::Budget', 1);
    template.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: {
        BudgetName: 'cube-keys-monthly-budget',
        BudgetType: 'COST',
        TimeUnit: 'MONTHLY',
        BudgetLimit: { Amount: 10, Unit: 'USD' },
      },
    });
  });
});

describe('InfraStack — busca semântica e assistente RAG (Desafio 2)', () => {
  const app = new cdk.App();
  const stack = new InfraStack(app, 'Desafio2TestStack');
  const template = Template.fromStack(stack);

  test('cria as funções Lambda de Search e Chat', () => {
    const lambdas = Object.keys(template.findResources('AWS::Lambda::Function'));
    expect(lambdas.some((id) => id.includes('SearchFunction'))).toBe(true);
    expect(lambdas.some((id) => id.includes('ChatFunction'))).toBe(true);
  });

  test('nao cria mais a tabela KnowledgeTable (vetores agora em S3 Vectors)', () => {
    // DynamoDB GlobalTables restantes: Products e Orders (2). KnowledgeTable foi removida.
    template.resourceCountIs('AWS::DynamoDB::GlobalTable', 2);
  });

  test('cria S3 Vectors bucket e indice para a KB', () => {
    template.resourceCountIs('AWS::S3Vectors::VectorBucket', 1);
    template.resourceCountIs('AWS::S3Vectors::Index', 1);
    template.hasResourceProperties('AWS::S3Vectors::Index', {
      DataType: 'float32',
      Dimension: 1024,
      DistanceMetric: 'cosine',
    });
  });

  test('cria Bedrock Knowledge Base com storage S3_VECTORS e Titan V2 (1024 dims)', () => {
    template.resourceCountIs('AWS::Bedrock::KnowledgeBase', 1);
    template.hasResourceProperties('AWS::Bedrock::KnowledgeBase', {
      Name: 'cube-keys-chavinho-kb',
      KnowledgeBaseConfiguration: {
        Type: 'VECTOR',
        VectorKnowledgeBaseConfiguration: {
          EmbeddingModelArn: Match.anyValue(),
          EmbeddingModelConfiguration: {
            BedrockEmbeddingModelConfiguration: {
              Dimensions: 1024,
              EmbeddingDataType: 'FLOAT32',
            },
          },
        },
      },
      StorageConfiguration: {
        Type: 'S3_VECTORS',
      },
    });
  });

  test('cria Data Source da KB com chunking NONE', () => {
    template.resourceCountIs('AWS::Bedrock::DataSource', 1);
    template.hasResourceProperties('AWS::Bedrock::DataSource', {
      Name: 'cube-keys-kb-ds',
      DataSourceConfiguration: {
        Type: 'S3',
      },
      VectorIngestionConfiguration: {
        ChunkingConfiguration: {
          ChunkingStrategy: 'NONE',
        },
      },
    });
  });

  test('cria Bedrock Guardrail para o chat', () => {
    template.resourceCountIs('AWS::Bedrock::Guardrail', 1);
    template.hasResourceProperties('AWS::Bedrock::Guardrail', {
      Name: 'cube-keys-chat-guardrail',
    });
  });

  test('concede permissão bedrock:Retrieve (KB) + bedrock:InvokeModel (Nova Lite); Titan usado apenas pela KB (ingestão)', () => {
    const policies = Object.values(template.findResources('AWS::IAM::Policy'));

    // Retrieve na KB (substitui o cálculo local de cosseno nas Lambdas)
    const hasRetrieve = policies.some((p: any) =>
      JSON.stringify(p).includes('bedrock:Retrieve')
    );
    expect(hasRetrieve).toBe(true);

    // Nova Lite permanece para geração de resposta
    const hasNova = policies.some((p: any) =>
      JSON.stringify(p).includes('bedrock:InvokeModel') &&
      JSON.stringify(p).includes('amazon.nova-lite-v1:0')
    );
    expect(hasNova).toBe(true);

    // O papel de serviço da KB (kbRole) precisa de bedrock:InvokeModel + Titan para
    // gerar embeddings durante a ingestão — isso é esperado e é serviço gerenciado, não local.
    const kbHasTitan = policies.some((p: any) =>
      JSON.stringify(p).includes('bedrock:InvokeModel') &&
      JSON.stringify(p).includes('amazon.titan-embed-text-v2:0')
    );
    expect(kbHasTitan).toBe(true);
  });

  test('injeta KNOWLEDGE_BASE_ID e guardrail nas Lambdas search e chat', () => {
    const search = Object.entries(template.findResources('AWS::Lambda::Function'))
      .filter(([, fn]: any) => fn.Properties?.Environment?.Variables?.KNOWLEDGE_BASE_ID);
    expect(search).toHaveLength(2); // SearchFunction + ChatFunction

    const chatEnv = (search.find(([, fn]: any) =>
      fn.Properties?.Environment?.Variables?.BEDROCK_GUARDRAIL_ID
    )?.[1] as any)?.Properties?.Environment?.Variables;
    expect(chatEnv.BEDROCK_GUARDRAIL_ID).toBeDefined();
    expect(chatEnv.BEDROCK_GUARDRAIL_VERSION).toBeDefined();
  });
});

describe('CloudFrontStack — front estatico', () => {
  const app = new cdk.App();
  const stack = new CloudFrontStack(app, 'CloudFrontTestStack', {
    apiBaseUrl: 'https://api.example.com',
    userPoolId: 'us-east-1_TESTPOOL',
    userPoolClientId: 'test-client-id',
  });
  const template = Template.fromStack(stack);

  test('cria bucket privado e um OAC', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
  });

  test('forca revalidacao de HTML/JS no navegador via Cache-Control', () => {
    const policies = template.findResources('AWS::CloudFront::ResponseHeadersPolicy');
    const values = Object.values(policies).flatMap((p: any) =>
      (p.Properties?.ResponseHeadersPolicyConfig?.CustomHeadersConfig?.Items || []).map(
        (h: any) => `${h.Header}:${h.Value}`,
      ),
    );
    expect(values).toContain('Cache-Control:no-cache, must-revalidate');

    const dist: any = Object.values(
      template.findResources('AWS::CloudFront::Distribution'),
    )[0];
    const policyId = dist.Properties.DistributionConfig.DefaultCacheBehavior.ResponseHeadersPolicyId;
    expect(policyId).toBeDefined();
  });

  test('define index.html como objeto raiz', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
      }),
    });
  });

  test('roteia /api/* para a API sem cache', () => {
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/api/*',
            AllowedMethods: Match.arrayWith(['POST']),
            CachePolicyId: Match.anyValue(),
            OriginRequestPolicyId: Match.anyValue(),
          }),
        ]),
      }),
    });
  });

  test('publica o frontend com invalidacao automatica do CloudFront', () => {
    template.resourceCountIs('Custom::CDKBucketDeployment', 1);
    const deployment: any = Object.values(
      template.findResources('Custom::CDKBucketDeployment'),
    )[0];
    expect(deployment.Properties.DistributionId).toBeDefined();
    expect(deployment.Properties.DistributionPaths).toEqual(['/*']);
  });

  test('nao cria User Pool redundante na CloudFrontStack', () => {
    template.resourceCountIs('AWS::Cognito::UserPool', 0);
  });

  test('gera o config.js com os IDs do Cognito recebidos por props', () => {
    const deployment: any = Object.values(
      template.findResources('Custom::CDKBucketDeployment'),
    )[0];
    // O segundo source sobrescreve o config.js do frontend com os IDs reais do Cognito.
    const configKey = (deployment.Properties.SourceObjectKeys as string[])[1].replace(/\.zip$/, '');
    const config = readAssetFile(app, stack, configKey, 'assets/js/config.js');
    expect(config).toBeDefined();
    expect(config).toContain("userPoolId: 'us-east-1_TESTPOOL'");
    expect(config).toContain("clientId: 'test-client-id'");
  });

  test('expõe a URL da distribution como Output', () => {
    template.hasOutput('DistributionUrl', { Value: Match.anyValue() });
  });
});

describe('Contrato unico de Cognito (OrdersFunction <-> config.js)', () => {
  const app = new cdk.App();
  const infra = new InfraStack(app, 'UnifiedInfra');
  const front = new CloudFrontStack(app, 'UnifiedFront', {
    apiBaseUrl: infra.apiBaseUrl,
    userPoolId: infra.userPoolId,
    userPoolClientId: infra.userPoolClientId,
  });
  const infraTemplate = Template.fromStack(infra);
  const frontTemplate = Template.fromStack(front);

  test('OrdersFunction e config.js recebem o mesmo User Pool da InfraStack', () => {
    const orders = Object.entries(infraTemplate.findResources('AWS::Lambda::Function'))
      .filter(([, fn]: any) => fn.Properties?.Environment?.Variables?.COGNITO_USER_POOL_ID);
    expect(orders).toHaveLength(1);
    const env = (orders[0][1] as any).Properties.Environment.Variables;
    const poolLogicalId = env.COGNITO_USER_POOL_ID.Ref;
    expect(infraTemplate.toJSON().Resources[poolLogicalId]).toBeDefined();

    const deployment: any = Object.values(
      frontTemplate.findResources('Custom::CDKBucketDeployment'),
    )[0];
    const configKey = (deployment.Properties.SourceObjectKeys as string[])[1].replace(/\.zip$/, '');
    const config = readAssetFile(app, front, configKey, 'assets/js/config.js');
    expect(config).toContain("userPoolId: '");
    expect(config).toContain("clientId: '");
  });
});
