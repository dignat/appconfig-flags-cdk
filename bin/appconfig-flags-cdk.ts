import { App } from 'aws-cdk-lib';
import { createStacks } from '../lib/create-stacks';

const app = new App();

// Region from .env (loaded by the app command in cdk.json), else the one the CDK CLI resolved from your AWS profile
const region = process.env.AWS_REGION ?? process.env.CDK_DEFAULT_REGION;

// All stacks share the account and Region, which cross-stack references require
createStacks(app, { env: { account: process.env.CDK_DEFAULT_ACCOUNT, region } });
