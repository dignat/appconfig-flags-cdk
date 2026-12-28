import { CfnOutput, Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Architecture, LayerVersion, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import * as path from 'node:path';
import type { FlagResources } from './appconfig-flags';

// Public SSM parameter that AWS keeps pointed at the latest AppConfig extension layer, in every commercial Region.
// Matches the arm64 architecture of the function below; the x86 one is /aws/service/aws-appconfig/lambda-extension/x86/latest
export const EXTENSION_LAYER_PARAMETER = '/aws/service/aws-appconfig/lambda-extension/arm64/latest';

// Flag the demo handler reads
const FLAG_NAME = 'new-checkout-flow';

// AppConfig extension layer. CloudFormation resolves the ARN from SSM at deploy time,
// so each deploy picks up the newest extension version for the stack's Region.
const extensionLayer = (scope: Construct) =>
  LayerVersion.fromLayerVersionArn(
    scope,
    'AppConfigExtension',
    StringParameter.valueForStringParameter(scope, EXTENSION_LAYER_PARAMETER),
  );

// Demo Lambda that reads one flag through the extension's local endpoint
const createCheckoutFunction = (scope: Construct, { application, environment, flags }: FlagResources) => {
  const fn = new NodejsFunction(scope, 'CheckoutFunction', {
    runtime: Runtime.NODEJS_22_X,
    // arm64 is cheaper per millisecond; the layer from the parameter above is built for it
    architecture: Architecture.ARM_64,
    entry: path.join(__dirname, '..', 'lambda', 'checkout', 'index.ts'),
    handler: 'handler',
    bundling: { format: OutputFormat.ESM, target: 'node22' },
    timeout: Duration.seconds(10),
    layers: [extensionLayer(scope)],
    // IDs from the feature flag stack: the handler builds the extension URL from them
    environment: {
      APPCONFIG_APPLICATION_ID: application.applicationId,
      APPCONFIG_ENVIRONMENT_ID: environment.environmentId,
      APPCONFIG_PROFILE_ID: flags.configurationProfileId,
      FLAG_NAME,
    },
    logGroup: new LogGroup(scope, 'CheckoutLogs', { retention: RetentionDays.ONE_WEEK }),
  });

  // The extension calls AppConfig with the function's role. Allow reading this one profile in this one environment.
  fn.addToRolePolicy(new PolicyStatement({
    actions: ['appconfig:StartConfigurationSession', 'appconfig:GetLatestConfiguration'],
    resources: [`${environment.environmentArn}/configuration/${flags.configurationProfileId}`],
  }));
  return fn;
};

// Build the app stack on top of the AppConfig resources from the feature flag stack
export const createCheckoutApp = (scope: Construct, flagResources: FlagResources) => {
  const fn = createCheckoutFunction(scope, flagResources);

  // Name printed after deploy, for `aws lambda invoke`
  new CfnOutput(scope, 'CheckoutFunctionName', { value: fn.functionName });
  return fn;
};
