#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { CloudFrontStack } from '../lib/cloudfront-stack';

const app = new cdk.App();

// O backend ja esta implantado no projeto original; este app so publica o front.
const apiBaseUrl = app.node.tryGetContext('apiBaseUrl') as string | undefined;
if (!apiBaseUrl) {
  throw new Error('Defina apiBaseUrl no cdk.json ou use -c apiBaseUrl=https://...');
}

new CloudFrontStack(app, 'CloudFrontStack', { apiBaseUrl });
