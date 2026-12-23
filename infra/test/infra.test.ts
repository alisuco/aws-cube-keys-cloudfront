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
    template.resourceCountIs('AWS::DynamoDB::GlobalTable', 2);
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

  test('semeia a tabela com o catalogo do products.json como JSON string', () => {
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      TableName: Match.anyValue(),
      Products: Match.stringLikeRegexp('Cyberpunk 2077: Phantom Liberty'),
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

  test('permite override temporário do Cognito na OrdersFunction (Opção A)', () => {
    const app2 = new cdk.App();
    const stack2 = new InfraStack(app2, 'OverrideStack', {
      activeCognitoUserPoolId: 'us-east-1_OLDPOOL',
      activeCognitoClientId: 'old-client-id',
    });
    const t = Template.fromStack(stack2);
    const orders = Object.entries(t.findResources('AWS::Lambda::Function'))
      .filter(([, fn]: any) => fn.Properties?.Environment?.Variables?.COGNITO_USER_POOL_ID);
    expect(orders).toHaveLength(1);
    const env = (orders[0][1] as any).Properties.Environment.Variables;
    expect(env.COGNITO_USER_POOL_ID).toBe('us-east-1_OLDPOOL');
    expect(env.COGNITO_CLIENT_ID).toBe('old-client-id');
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

  test('processor atualiza pedidos sem permissao SES', () => {
    const policies = template.findResources('AWS::IAM::Policy');
    const hasSesSendEmail = Object.values(policies).some((policy: any) =>
      JSON.stringify(policy).includes('ses:SendEmail'),
    );
    expect(hasSesSendEmail).toBe(false);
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

  test('publica o frontend sem invalidacao do CloudFront (SCP nega CreateInvalidation)', () => {
    template.resourceCountIs('Custom::CDKBucketDeployment', 1);
    const deployment: any = Object.values(
      template.findResources('Custom::CDKBucketDeployment'),
    )[0];
    expect(deployment.Properties.DistributionId).toBeUndefined();
    expect(deployment.Properties.DistributionPaths).toBeUndefined();
  });

  test('mantem o User Pool antigo com RETAIN durante a transicao da Opção A', () => {
    template.hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    });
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
