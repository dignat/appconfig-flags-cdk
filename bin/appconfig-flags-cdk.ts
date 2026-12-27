import * as cdk from 'aws-cdk-lib';
import { createAppConfigResources } from '../lib/appconfig-flags';

const app = new cdk.App();
const stack = new cdk.Stack(app, 'AppconfigFlagsStack', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
});
createAppConfigResources(stack);
