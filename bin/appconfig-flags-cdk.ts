import { App } from 'aws-cdk-lib';
import { createStacks } from '../lib/create-stacks';

const app = new App();

// All stacks share the account and Region, which cross-stack references require
createStacks(app, { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION } });
