#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { InfraStack } from '../lib/infra-stack';
import { CloudFrontStack } from '../lib/cloudfront-stack';

const app = new cdk.App();

// Instancia o InfraStack (backend: DynamoDB, Lambdas, API Gateway, EventBridge)
const infra = new InfraStack(app, 'InfraStack');

// Instancia o CloudFrontStack (frontend S3 + CloudFront + Cognito)
// Conecta a URL da API gerada pelo InfraStack automaticamente
new CloudFrontStack(app, 'CloudFrontStack', {
  apiBaseUrl: infra.apiBaseUrl,
});
