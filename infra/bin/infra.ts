#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { InfraStack } from '../lib/infra-stack';
import { CloudFrontStack } from '../lib/cloudfront-stack';

const app = new cdk.App();

const activeCognitoUserPoolId = app.node.tryGetContext('activeCognitoUserPoolId');
const activeCognitoClientId = app.node.tryGetContext('activeCognitoClientId');

// Backend + Auth (DynamoDB, Lambdas, API Gateway, EventBridge, Cognito)
const infra = new InfraStack(app, 'InfraStack', {
  activeCognitoUserPoolId: typeof activeCognitoUserPoolId === 'string' ? activeCognitoUserPoolId : undefined,
  activeCognitoClientId: typeof activeCognitoClientId === 'string' ? activeCognitoClientId : undefined,
});

// Frontend (S3 + CloudFront) consumindo API e Cognito da InfraStack
new CloudFrontStack(app, 'CloudFrontStack', {
  apiBaseUrl: infra.apiBaseUrl,
  // Config.js aponta para o pool NOVO (criado na InfraStack) para funcionar após o TTL.
  userPoolId: infra.userPoolId,
  userPoolClientId: infra.userPoolClientId,
});
