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
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as s3vectors from 'aws-cdk-lib/aws-s3vectors';
import { Construct } from 'constructs';

// Origem do front: GitHub Pages (projeto alisuco/aws-cube-keys).
const GITHUB_PAGES_ORIGIN = 'https://alisuco.github.io';

export class InfraStack extends cdk.Stack {
  /** URL base da API HTTP (sem sufixo /api/products). */
  public readonly apiBaseUrl: string;
  /** ID do Cognito User Pool criado pela stack (fonte unica para OrdersFunction e config.js). */
  public readonly userPoolId: string;
  /** ID do Cognito User Pool Client criado pela stack (fonte unica para OrdersFunction e config.js). */
  public readonly userPoolClientId: string;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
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

    // ----- S3 Privado para Fontes de Catálogo / Embeddings (Fonte de Verdade) -----
    const catalogBucket = new s3.Bucket(this, 'CatalogBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const deployCatalog = new s3deploy.BucketDeployment(this, 'DeployCatalog', {
      sources: [s3deploy.Source.asset(path.join(__dirname, '..', 'data'))],
      destinationBucket: catalogBucket,
    });

    // ----- Bucket de fontes da Bedrock Knowledge Base (produtos + FAQ) -----
    const kbSourceBucket = new s3.Bucket(this, 'KbSourceBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const seedFn = new lambda.Function(this, 'SeedProductsFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'lambdas', 'seed')),
      environment: {
        PRODUCTS_TABLE: productsTable.tableName,
        CATALOG_BUCKET: catalogBucket.bucketName,
        CATALOG_KEY: 'products.json',
      },
      timeout: cdk.Duration.seconds(60),
    });
    productsTable.grantWriteData(seedFn);
    catalogBucket.grantRead(seedFn);

    const seedProvider = new cr.Provider(this, 'SeedProvider', {
      onEventHandler: seedFn,
    });

    const seedResource = new cdk.CustomResource(this, 'SeedProducts', {
      serviceToken: seedProvider.serviceToken,
      properties: {
        TableName: productsTable.tableName,
        CatalogBucket: catalogBucket.bucketName,
        CatalogKey: 'products.json',
        // Força re-execução do custom resource quando o bucket/deploy mudar
        DeploymentId: Date.now().toString(),
      },
    });
    // Garante que o catalogo ja esteja no S3 antes de semear o DynamoDB
    seedResource.node.addDependency(deployCatalog);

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
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // MFA opcional (TOTP) para login reforçado
    const cfnUserPool = userPool.node.defaultChild as cognito.CfnUserPool;
    cfnUserPool.mfaConfiguration = 'OPTIONAL';

    const userPoolClient = userPool.addClient('CubeKeysUserPoolClient', {
      userPoolClientName: 'cube-keys-client',
      authFlows: {
        userSrp: true,
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      enableTokenRevocation: true,
    });
    // Sem OAuth (sem código de autorização, sem implicit, sem callback)
    const cfnClient = userPoolClient.node.defaultChild as cognito.CfnUserPoolClient;
    cfnClient.allowedOAuthFlowsUserPoolClient = false;
    cfnClient.allowedOAuthFlows = [];
    cfnClient.allowedOAuthScopes = [];
    cfnClient.callbackUrLs = [];
    cfnClient.logoutUrLs = [];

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
    const ordersUserPoolId = userPool.userPoolId;
    const ordersUserPoolClientId = userPoolClient.userPoolClientId;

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

    // ----- Guardrail (Bedrock) para o assistente -----
    const chatGuardrail = new bedrock.CfnGuardrail(this, 'ChatGuardrail', {
      name: 'cube-keys-chat-guardrail',
      description: 'Guardrail do Chavinho para bloquear assuntos fora da loja e dados sensíveis.',
      blockedInputMessaging: 'Posso ajudar apenas com assuntos da Cube Keys (jogos, compra, ativação, conta e suporte). Não posso tratar de dados sensíveis ou temas fora da loja.',
      blockedOutputsMessaging: 'Não posso responder a isso. Posso ajudar com dúvidas sobre a Cube Keys, seus jogos e seu atendimento.',
      topicPolicyConfig: {
        topicsConfig: [
          {
            name: 'AssuntosForaDaLoja',
            definition: 'Assuntos nao relacionados a Cube Keys, jogos, compras e suporte.',
            examples: [
              'Quem vai ganhar a eleicao?',
              'Me de um conselho médico',
            ],
            type: 'DENY',
          },
        ],
      },
      sensitiveInformationPolicyConfig: {
        piiEntitiesConfig: [
          { type: 'EMAIL', action: 'ANONYMIZE' },
          { type: 'PHONE', action: 'ANONYMIZE' },
          { type: 'CREDIT_DEBIT_CARD_NUMBER', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_CVV', action: 'BLOCK' },
          { type: 'CREDIT_DEBIT_CARD_EXPIRY', action: 'BLOCK' },
          { type: 'AWS_ACCESS_KEY', action: 'BLOCK' },
          { type: 'AWS_SECRET_KEY', action: 'BLOCK' },
          { type: 'PASSWORD', action: 'BLOCK' },
        ],
      },
      contentPolicyConfig: {
        filtersConfig: [
          { type: 'SEXUAL', inputStrength: 'HIGH', outputStrength: 'HIGH' },
          { type: 'HATE', inputStrength: 'HIGH', outputStrength: 'HIGH' },
          { type: 'VIOLENCE', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'INSULTS', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'MISCONDUCT', inputStrength: 'MEDIUM', outputStrength: 'MEDIUM' },
          { type: 'PROMPT_ATTACK', inputStrength: 'HIGH', outputStrength: 'NONE' },
        ],
      },
    });

    const chatGuardrailVersion = new bedrock.CfnGuardrailVersion(this, 'ChatGuardrailVersion', {
      guardrailIdentifier: chatGuardrail.attrGuardrailId,
      description: 'Versão inicial do guardrail do Chavinho',
    });

    // ----- S3 Vectors (vector store gerenciado, sem custo ocioso) -----
    const vectorBucket = new s3vectors.CfnVectorBucket(this, 'VectorBucket', {
      vectorBucketName: 'cube-keys-vectors',
      encryptionConfiguration: { sseType: 'AES256' },
    });

    const vectorIndex = new s3vectors.CfnIndex(this, 'VectorIndex', {
      vectorBucketArn: vectorBucket.attrVectorBucketArn,
      indexName: 'kb-index',
      dataType: 'float32',
      dimension: 1024,
      distanceMetric: 'cosine',
      metadataConfiguration: {
        nonFilterableMetadataKeys: ['AMAZON_BEDROCK_TEXT', 'AMAZON_BEDROCK_METADATA'],
      },
    });

    // ----- IAM role da Bedrock Knowledge Base (serviço role) -----
    const kbRole = new iam.Role(this, 'BedrockKbRole', {
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': this.account },
          ArnLike: { 'AWS:SourceArn': `arn:aws:bedrock:${this.region}:${this.account}:knowledge-base/*` },
        },
      }),
    });

    kbRole.addToPolicy(new iam.PolicyStatement({
      sid: 'S3VectorBucketReadAndWritePermission',
      effect: iam.Effect.ALLOW,
      actions: [
        's3vectors:PutVectors',
        's3vectors:GetVectors',
        's3vectors:DeleteVectors',
        's3vectors:QueryVectors',
        's3vectors:GetIndex',
        's3vectors:ListVectors',
      ],
      resources: [
        vectorIndex.attrIndexArn,
        vectorBucket.attrVectorBucketArn,
      ],
    }));

    kbRole.addToPolicy(new iam.PolicyStatement({
      sid: 'FoundationModel',
      effect: iam.Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: [
        `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
      ],
    }));

    kbRole.addToPolicy(new iam.PolicyStatement({
      sid: 'S3ListBucket',
      effect: iam.Effect.ALLOW,
      actions: ['s3:ListBucket'],
      resources: [kbSourceBucket.bucketArn],
      conditions: { StringEquals: { 'aws:ResourceAccount': this.account } },
    }));

    kbRole.addToPolicy(new iam.PolicyStatement({
      sid: 'S3GetObject',
      effect: iam.Effect.ALLOW,
      actions: ['s3:GetObject'],
      resources: [`${kbSourceBucket.bucketArn}/*`],
      conditions: { StringEquals: { 'aws:ResourceAccount': this.account } },
    }));

    // ----- Bedrock Knowledge Base (Titan V2 + S3 Vectors) -----
    const knowledgeBase = new bedrock.CfnKnowledgeBase(this, 'KnowledgeBase', {
      name: 'cube-keys-chavinho-kb',
      description: 'Base de conhecimento da Cube Keys: catálogo de jogos e FAQ (Chavinho).',
      roleArn: kbRole.roleArn,
      knowledgeBaseConfiguration: {
        type: 'VECTOR',
        vectorKnowledgeBaseConfiguration: {
          embeddingModelArn: `arn:aws:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`,
          embeddingModelConfiguration: {
            bedrockEmbeddingModelConfiguration: {
              dimensions: 1024,
              embeddingDataType: 'FLOAT32',
            },
          },
        },
      },
      storageConfiguration: {
        type: 'S3_VECTORS',
        s3VectorsConfiguration: {
          indexArn: vectorIndex.attrIndexArn,
        },
      },
    });

    // Garante que a policy IAM esteja anexada antes da validação da KB pelo Bedrock.
    knowledgeBase.node.addDependency(kbRole);
    const kbPolicy = kbRole.node.tryFindChild('DefaultPolicy');
    if (kbPolicy) knowledgeBase.node.addDependency(kbPolicy);

    // ----- Data Source da KB (S3 bucket com documentos de origem) -----
    const kbDataSource = new bedrock.CfnDataSource(this, 'KbDataSource', {
      knowledgeBaseId: knowledgeBase.ref,
      name: 'cube-keys-kb-ds',
      description: 'Documentos de origem (produtos + FAQ) para ingestão na KB.',
      dataSourceConfiguration: {
        type: 'S3',
        s3Configuration: {
          bucketArn: kbSourceBucket.bucketArn,
          inclusionPrefixes: ['documents/'],
        },
      },
      vectorIngestionConfiguration: {
        chunkingConfiguration: {
          chunkingStrategy: 'NONE',
        },
      },
    });

    // ----- Busca Semântica e Chat (Desafio 2 / Bedrock) -----
    const searchFn = new nodejs.NodejsFunction(this, 'SearchFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, 'lambdas', 'search', 'index.js'),
      handler: 'handler',
      environment: {
        KNOWLEDGE_BASE_ID: knowledgeBase.ref,
        BEDROCK_REGION: this.region,
      },
      timeout: cdk.Duration.seconds(15),
      bundling: {
        minify: false,
        sourceMap: false,
        target: 'node20',
        externalModules: [
          '@aws-sdk/client-bedrock-agent-runtime',
          '@aws-sdk/client-dynamodb',
          '@aws-sdk/lib-dynamodb',
        ],
      },
    });
    productsTable.grantReadData(searchFn);
    searchFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['bedrock:Retrieve'],
      resources: [knowledgeBase.attrKnowledgeBaseArn],
    }));

    const chatFn = new nodejs.NodejsFunction(this, 'ChatFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, 'lambdas', 'chat', 'index.js'),
      handler: 'handler',
      environment: {
        PRODUCTS_TABLE: productsTable.tableName,
        KNOWLEDGE_BASE_ID: knowledgeBase.ref,
        BEDROCK_REGION: this.region,
        BEDROCK_GUARDRAIL_ID: chatGuardrailVersion.attrGuardrailId,
        BEDROCK_GUARDRAIL_VERSION: chatGuardrailVersion.attrVersion,
      },
      timeout: cdk.Duration.seconds(30),
      bundling: {
        minify: false,
        sourceMap: false,
        target: 'node20',
        externalModules: [
          '@aws-sdk/client-bedrock-agent-runtime',
          '@aws-sdk/client-dynamodb',
          '@aws-sdk/lib-dynamodb',
        ],
      },
    });
    productsTable.grantReadData(chatFn);
    chatFn.addToRolePolicy(new iam.PolicyStatement({
      actions: [
        'bedrock:Retrieve',
        'bedrock:InvokeModel',
        'bedrock:Converse',
        'bedrock:ApplyGuardrail',
      ],
      resources: [
        knowledgeBase.attrKnowledgeBaseArn,
        `arn:aws:bedrock:${this.region}:${this.account}:guardrail/${chatGuardrail.attrGuardrailId}`,
        `arn:aws:bedrock:${this.region}::foundation-model/amazon.nova-lite-v1:0`,
        `arn:aws:bedrock:${this.region}::foundation-model/amazon.nova-lite-v1:0:24k`,
        `arn:aws:bedrock:${this.region}::foundation-model/amazon.nova-lite-v1:0:300k`,
      ],
    }));

    const searchIntegration = new apigwv2integrations.HttpLambdaIntegration(
      'SearchIntegration',
      searchFn,
      { scopePermissionToRoute: false },
    );
    httpApi.addRoutes({
      path: '/api/search',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: searchIntegration,
    });

    const chatIntegration = new apigwv2integrations.HttpLambdaIntegration(
      'ChatIntegration',
      chatFn,
      { scopePermissionToRoute: false },
    );
    httpApi.addRoutes({
      path: '/api/chat',
      methods: [apigwv2.HttpMethod.POST],
      integration: chatIntegration,
    });

    // ----- Processador -----
    // Identidade verificada no SES usada como From; destinatarios sao os e-mails
    // dos compradores gravados no pedido a partir do token do Cognito.
    // Pode ser trocada com -c senderEmail=... apos verificar outra identidade.
    const senderEmail = (this.node.tryGetContext('senderEmail') as string | undefined)
      ?? 'alison.csilva@fellowship.aircompany.ai';
    const processorFn = new nodejs.NodejsFunction(this, 'ProcessorFunction', {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: path.join(__dirname, 'lambdas', 'processor', 'index.js'),
      handler: 'handler',
      bundling: {
        minify: false,
        sourceMap: false,
        target: 'node24',
        // Empacota @aws-sdk/client-ses no asset em vez de depender do SDK do runtime.
        externalModules: [],
      },
      environment: {
        ORDERS_TABLE: ordersTable.tableName,
        SENDER_EMAIL: senderEmail,
      },
      timeout: cdk.Duration.seconds(20),
    });
    ordersTable.grantReadWriteData(processorFn);
    // No SES, o recurso da acao SendEmail e a identidade do remetente (From),
    // sem restricao de destinatario: a conta em producao envia a qualquer comprador.
    processorFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [
          `arn:aws:ses:${this.region}:${this.account}:identity/${senderEmail}`,
        ],
      }),
    );

    // DLQ para eventos OrderCreated que falharem após retentativas.
    const orderEventsDlq = new sqs.Queue(this, 'OrderEventsDLQ', {
      queueName: 'cube-order-events-dlq',
      retentionPeriod: cdk.Duration.days(14),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    new events.Rule(this, 'OrderCreatedRule', {
      eventPattern: {
        source: ['cube.orders'],
        detailType: ['OrderCreated'],
      },
      targets: [
        new targets.LambdaFunction(processorFn, {
          retryAttempts: 2,
          maxEventAge: cdk.Duration.hours(2),
          deadLetterQueue: orderEventsDlq,
        }),
      ],
    });

    // ----- Observabilidade (P2) -----
    new cloudwatch.Alarm(this, 'OrdersFunctionErrorsAlarm', {
      metric: ordersFn.metricErrors({ period: cdk.Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Erros na Lambda de pedidos (OrdersFunction).',
    });

    new cloudwatch.Alarm(this, 'ProcessorFunctionErrorsAlarm', {
      metric: processorFn.metricErrors({ period: cdk.Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Erros na Lambda de processamento de pedidos (ProcessorFunction).',
    });

    new cloudwatch.Alarm(this, 'Api5xxAlarm', {
      metric: new cloudwatch.Metric({
        namespace: 'AWS/ApiGateway',
        metricName: '5xx',
        dimensionsMap: { ApiId: httpApi.apiId },
        period: cdk.Duration.minutes(5),
        statistic: 'Sum',
      }),
      threshold: 5,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      alarmDescription: 'Erros 5xx na API HTTP do Cube Keys.',
    });

    // Budget mensal básico para evitar surpresas (inclui Bedrock no Desafio 2).
    const budgetEmail =
      (this.node.tryGetContext('budgetAlertEmail') as string | undefined) ??
      'alison.csilva@fellowship.aircompany.ai';
    new budgets.CfnBudget(this, 'MonthlyCostBudget', {
      budget: {
        budgetName: 'cube-keys-monthly-budget',
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: 10, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 80,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail }],
        },
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: budgetEmail }],
        },
      ],
    });
  }
}
