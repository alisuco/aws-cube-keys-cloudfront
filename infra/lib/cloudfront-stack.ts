import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { Construct } from 'constructs';

export interface CloudFrontStackProps extends cdk.StackProps {
  /** URL da API (API Gateway) usada pelo behavior /api/*. */
  readonly apiBaseUrl: string;
  /** ID do User Pool do Cognito criado na InfraStack (usado no config.js novo). */
  readonly userPoolId: string;
  /** ID do Client do User Pool do Cognito criado na InfraStack (usado no config.js novo). */
  readonly userPoolClientId: string;
}

export class CloudFrontStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: CloudFrontStackProps) {
    super(scope, id, props);

    // Bucket privado: o unico caminho de leitura e o CloudFront via OAC.
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // Cria o OAC e ja concede s3:GetObject condicionado a esta distribution.
    const siteOrigin = origins.S3BucketOrigin.withOriginAccessControl(siteBucket);

    // HttpOrigin nao aceita a URL completa: extrai apenas o hostname da API.
    const apiDomain = cdk.Fn.select(0, cdk.Fn.split('/', cdk.Fn.select(1, cdk.Fn.split('//', props.apiBaseUrl))));
    const apiOrigin = new origins.HttpOrigin(apiDomain, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
    });

    const distribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      defaultRootObject: 'index.html',
      comment: 'Cube Keys - versao CloudFront (fork)',
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: apiOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
    });

    // User Pool antigo (us-east-1_WGyrMfKaq) foi criado nesta stack antes da migração.
    // Mantido com RETAIN para não apagar usuários durante a Opção A (cache do CloudFront
    // ainda serve o config.js antigo). REMOVER após limpeza final (ver plano-desafio2.md).
    const legacyUserPool = new cognito.UserPool(this, 'CubeKeysUserPool', {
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
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    legacyUserPool.addClient('CubeKeysUserPoolClient', {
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
    legacyUserPool.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);

    // Deploy estático + config.js (pool NOVO). Omitimos completamente a prop distribution
    // e distributionPaths para evitar que o CDK crie o Custom Resource de invalidação do CloudFront.
    new s3deploy.BucketDeployment(this, 'DeploySite', {
      sources: [
        s3deploy.Source.asset(path.join(__dirname, '..', '..', 'frontend')),
        s3deploy.Source.data(
          'assets/js/config.js',
          `// Configuracao de endpoints e Cognito do projeto Cube Keys\n` +
            `window.CUBE_API_BASE_URL = window.location.origin;\n\n` +
            `window.CUBE_COGNITO_CONFIG = {\n` +
            `  region: '${this.region}',\n` +
            `  userPoolId: '${props.userPoolId}',\n` +
            `  clientId: '${props.userPoolClientId}'\n` +
            `};\n`,
        ),
      ],
      destinationBucket: siteBucket,
    });

    new cdk.CfnOutput(this, 'DistributionUrl', {
      value: `https://${distribution.distributionDomainName}`,
      description: 'URL publica da loja servida pelo CloudFront',
    });

    new cdk.CfnOutput(this, 'UserPoolId', {
      value: props.userPoolId,
      description: 'ID do User Pool do Amazon Cognito',
    });

    new cdk.CfnOutput(this, 'UserPoolClientId', {
      value: props.userPoolClientId,
      description: 'ID do Client do User Pool do Amazon Cognito',
    });
  }
}
