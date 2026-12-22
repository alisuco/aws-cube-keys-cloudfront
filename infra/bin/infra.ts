#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { InfraStack } from '../lib/infra-stack';
import { CloudFrontStack } from '../lib/cloudfront-stack';

const app = new cdk.App();

// Backend + Auth (DynamoDB, Lambdas, API Gateway, EventBridge, Cognito)
const infra = new InfraStack(app, 'InfraStack');

// Frontend (S3 + CloudFront) consumindo API e Cognito da InfraStack
new CloudFrontStack(app, 'CloudFrontStack', {
  apiBaseUrl: infra.apiBaseUrl,
  userPoolId: infra.userPoolId,
  userPoolClientId: infra.userPoolClientId,
});
