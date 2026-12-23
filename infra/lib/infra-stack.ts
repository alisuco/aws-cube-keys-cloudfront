import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';

// Origem do front: GitHub Pages (projeto alisuco/aws-cube-keys).
const GITHUB_PAGES_ORIGIN = 'https://alisuco.github.io';

export interface InfraStackProps extends cdk.StackProps {
  /**
   * Override temporário (Opção A / Desafio 1): aponta a OrdersFunction para um User Pool
   * já existente para alinhar com o config.js em cache no CloudFront.
   * O config.js novo continua sendo gerado com o pool criado por esta stack.
   * Remover após a expiração do cache + deploy --all (ver plano-desafio2.md).
   */
  readonly activeCognitoUserPoolId?: string;
  readonly activeCognitoClientId?: string;
}

export class InfraStack extends cdk.Stack {
  /** URL base da API HTTP (sem sufixo /api/products). */
  public readonly apiBaseUrl: string;
  /** ID do Cognito User Pool criado pela stack (fonte para o config.js). */
  public readonly userPoolId: string;
  /** ID do Cognito User Pool Client criado pela stack (fonte para o config.js). */
  public readonly userPoolClientId: string;

  constructor(scope: Construct, id: string, props: InfraStackProps = {}) {
    super(scope, id, props);

    // ----- Catalogo -----
    const productsTable = new dynamodb.TableV2(this, 'ProductsTable', {
      partitionKey: { name: 'id', type: dynamodb.AttributeType.NUMBER },
      billing: dynamodb.Billing.onDemand(),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const productsFn = new lambda.Function(this, 'ProductsFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'lambdas', 'products')),
      environment: { PRODUCTS_TABLE: productsTable.tableName },
      timeout: cdk.Duration.seconds(10),
    });
    productsTable.grantReadData(productsFn);

    const productsIntegration = new apigwv2integrations.HttpLambdaIntegration(
      'ProductsIntegration',
      productsFn,
      { scopePermissionToRoute: false },
    );

    // O front esta no CloudFront/S3 na mesma origem do CloudFront; permitimos o origin adequado.
    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      corsPreflight: {
        allowOrigins: [GITHUB_PAGES_ORIGIN],
        allowMethods: [apigwv2.CorsHttpMethod.GET, apigwv2.CorsHttpMethod.POST],
        allowHeaders: ['content-type'],
      },
    });
    httpApi.addRoutes({
      path: '/api/products',
      methods: [apigwv2.HttpMethod.GET],
      integration: productsIntegration,
    });
    httpApi.addRoutes({
      path: '/api/products/{id}',
      methods: [apigwv2.HttpMethod.GET],
      integration: productsIntegration,
    });

    this.apiBaseUrl = httpApi.apiEndpoint;

    // O seed recebe o catalogo direto do products.json no sintetizador.
    const seedFn = new lambda.Function(this, 'SeedProductsFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'lambdas', 'seed')),
      timeout: cdk.Duration.seconds(60),
    });
    productsTable.grantWriteData(seedFn);

    const seedProvider = new cr.Provider(this, 'SeedProvider', {
      onEventHandler: seedFn,
    });

    const products = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, '..', '..', 'frontend', 'data', 'products.json'),
        'utf8',
      ),
    ) as Array<Record<string, unknown>>;

    new cdk.CustomResource(this, 'SeedProducts', {
      serviceToken: seedProvider.serviceToken,
      properties: {
        TableName: productsTable.tableName,
        // CloudFormation converte valores de custom resource para string:
        // enviar o JSON como texto preserva os numeros (id da chave da tabela).
        Products: JSON.stringify(products),
      },
    });

    new cdk.CfnOutput(this, 'ProductsApiUrl', {
      value: `${httpApi.apiEndpoint}/api/products`,
      description: 'URL da API de produtos (copiar para assets/js/config.js)',
    });

    // ----- Amazon Cognito Auth -----
    const userPool = new cognito.UserPool(this, 'CubeKeysUserPool', {
      userPoolName: 'cube-keys-user-pool',
      selfSignUpEnabled: true,
      signInAliases: { email: true, username: false },
      autoVerify: { email: true },
      standardAttributes: {
        fullname: { required: true, mutable: true },
        email: { required: true, mutable: false },
      },
      passwordPolicy: {
        minLength: 6,
        requireLowercase: false,
        requireUppercase: false,
        requireDigits: false,
        requireSymbols: false,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const userPoolClient = userPool.addClient('CubeKeysUserPoolClient', {
      userPoolClientName: 'cube-keys-client',
      authFlows: {
        userPassword: true,
        userSrp: true,
      },
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
    });

    this.userPoolId = userPool.userPoolId;
    this.userPoolClientId = userPoolClient.userPoolClientId;

    // ----- Pedidos -----
    const ordersTable = new dynamodb.TableV2(this, 'OrdersTable', {
      partitionKey: { name: 'orderId', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Durante a Opção A, a OrdersFunction valida contra o pool antigo (cache do front).
    // O config.js no S3 já aponta para o pool novo desta stack.
    const ordersUserPoolId = props.activeCognitoUserPoolId ?? userPool.userPoolId;
    const ordersUserPoolClientId = props.activeCognitoClientId ?? userPoolClient.userPoolClientId;

    const ordersFn = new nodejs.NodejsFunction(this, 'OrdersFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, 'lambdas', 'orders', 'index.js'),
      handler: 'handler',
      environment: {
        ORDERS_TABLE: ordersTable.tableName,
        PRODUCTS_TABLE: productsTable.tableName,
        EVENT_BUS_NAME: 'default',
        COGNITO_USER_POOL_ID: ordersUserPoolId,
        COGNITO_CLIENT_ID: ordersUserPoolClientId,
      },
      timeout: cdk.Duration.seconds(10),
      bundling: {
        minify: false,
        sourceMap: false,
        target: 'node20',
        externalModules: ['@aws-sdk/*'],
      },
    });
    ordersTable.grantReadWriteData(ordersFn);
    productsTable.grantReadData(ordersFn);

    const eventBus = events.EventBus.fromEventBusName(this, 'DefaultEventBus', 'default');
    eventBus.grantPutEventsTo(ordersFn);

    const ordersIntegration = new apigwv2integrations.HttpLambdaIntegration(
      'OrdersIntegration',
      ordersFn,
      { scopePermissionToRoute: false },
    );
    httpApi.addRoutes({
      path: '/api/orders',
      methods: [apigwv2.HttpMethod.POST],
      integration: ordersIntegration,
    });
    httpApi.addRoutes({
      path: '/api/orders/{orderId}',
      methods: [apigwv2.HttpMethod.GET],
      integration: ordersIntegration,
    });

    // ----- Processador -----
    const processorFn = new lambda.Function(this, 'ProcessorFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'lambdas', 'processor')),
      environment: {
        ORDERS_TABLE: ordersTable.tableName,
      },
      timeout: cdk.Duration.seconds(20),
    });
    ordersTable.grantReadWriteData(processorFn);

    new events.Rule(this, 'OrderCreatedRule', {
      eventPattern: {
        source: ['cube.orders'],
        detailType: ['OrderCreated'],
      },
      targets: [new targets.LambdaFunction(processorFn, { retryAttempts: 2 })],
    });
  }
}
