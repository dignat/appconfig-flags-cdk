import { CfnOutput, CustomResource, Duration, Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { type IFunction, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Provider } from 'aws-cdk-lib/custom-resources';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FlagResources } from './appconfig-flags';

// After-deploy stack: the init Lambda and the custom resource that runs it.
// The custom resource's Timestamp changes on every synth, so this stack is updated on every deploy
// and the Lambda adds any new flags from flags.json to the profile created by the AppConfig stack.

// Read flags.json at synth time; it is the list of flags and their default values
const readFlagsFile = () => fs.readFileSync(path.join(__dirname, '..', 'flags', 'flags.json'), 'utf8');

// Lambda that adds new flags from flags.json to the live config and deploys them
const createInitFunction = (scope: Construct, { application, strategy }: FlagResources) => {
  const stack = Stack.of(scope);

  // NodejsFunction bundles the TypeScript handler with esbuild at synth time
  const fn = new NodejsFunction(scope, 'InitDeploymentFunction', {
    runtime: Runtime.NODEJS_22_X,
    entry: path.join(__dirname, '..', 'lambda', 'init-flags', 'index.ts'),
    handler: 'handler',
    // ESM output for Node 22; the AWS SDK v3 is in the runtime, so esbuild leaves it out of the bundle
    bundling: { format: OutputFormat.ESM, target: 'node22' },
    timeout: Duration.minutes(1),
    // Own log group so the logs expire after a week instead of being kept forever
    logGroup: new LogGroup(scope, 'InitDeploymentLogs', { retention: RetentionDays.ONE_WEEK }),
  });

  // ARNs scoped to this application and this deployment strategy only (least privilege)
  const base = `arn:${stack.partition}:appconfig:${stack.region}:${stack.account}`;
  const appArn = `${base}:application/${application.applicationId}`;

  // Permissions for each step of the Lambda: list versions, read the latest, create a new one, deploy it.
  // `${appArn}/*` covers the profile and the environment under the application.
  fn.addToRolePolicy(new PolicyStatement({
    actions: [
      'appconfig:ListHostedConfigurationVersions',
      'appconfig:GetHostedConfigurationVersion',
      'appconfig:CreateHostedConfigurationVersion',
      'appconfig:StartDeployment',
    ],
    resources: [appArn, `${appArn}/*`, `${base}:deploymentstrategy/${strategy.deploymentStrategyId}`],
  }));
  return fn;
};

// Custom resource that invokes the init Lambda on every stack create and update
const createDeploymentTrigger = (
  scope: Construct,
  fn: IFunction,
  { application, environment, strategy, flags }: FlagResources,
  timestamp: string,
  flagsJson: string,
) => {
  // The provider framework calls the Lambda and reports the result back to CloudFormation
  const provider = new Provider(scope, 'InitDeploymentProvider', { onEventHandler: fn });

  // These properties arrive in the Lambda as event.ResourceProperties.
  // The IDs are imports from the AppConfig stack, which is why that stack deploys first.
  return new CustomResource(scope, 'InitialDeployment', {
    serviceToken: provider.serviceToken,
    properties: {
      ApplicationId: application.applicationId,
      EnvironmentId: environment.environmentId,
      ConfigurationProfileId: flags.configurationProfileId,
      DeploymentStrategyId: strategy.deploymentStrategyId,
      // Changes on every synth, so CloudFormation sends an Update and the Lambda checks for new flags
      Timestamp: timestamp,
      // Passed as a string: CloudFormation would turn nested booleans and numbers into strings.
      // Parse and stringify again to fail the synth early if flags.json is not valid JSON.
      Flags: JSON.stringify(JSON.parse(flagsJson)),
    },
  });
};

// Build the after-deploy stack. timestamp and flagsJson are parameters so tests can control them.
export const createFlagsSync = (
  scope: Construct,
  flagResources: FlagResources,
  timestamp = new Date().toISOString(),
  flagsJson = readFlagsFile(),
) => {
  // 1. Init Lambda with permissions on the AppConfig stack's application and strategy
  const fn = createInitFunction(scope, flagResources);

  // 2. Custom resource that runs the Lambda on every deploy
  const trigger = createDeploymentTrigger(scope, fn, flagResources, timestamp, flagsJson);

  // 3. Names of the flags added by this deploy ('none' when nothing was new)
  new CfnOutput(scope, 'AddedFlags', { value: trigger.getAttString('AddedFlags') });
  return trigger;
};
