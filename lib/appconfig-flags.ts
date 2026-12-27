import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as appconfig from 'aws-cdk-lib/aws-appconfig';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cr from 'aws-cdk-lib/custom-resources';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as path from 'node:path';

const createApplication = (scope: Construct) =>
  new appconfig.Application(scope, 'Application', {
    applicationName: 'checkout-service',
    description: 'Feature flags for the checkout service',
  });

const createEnvironment = (scope: Construct, application: appconfig.Application) =>
  new appconfig.Environment(scope, 'DevEnvironment', {
    application,
    environmentName: 'dev',
    description: 'Development environment',
  });

const createDeploymentStrategy = (scope: Construct) =>
  new appconfig.DeploymentStrategy(scope, 'LinearStrategy', {
    deploymentStrategyName: 'linear-50-percent-2min',
    description: 'Roll out 50% of targets per step over 2 minutes, then bake 2 minutes',
    rolloutStrategy: appconfig.RolloutStrategy.linear({
      growthFactor: 50,
      deploymentDuration: cdk.Duration.minutes(2),
      finalBakeTime: cdk.Duration.minutes(2),
    }),
  });

const createFlagsConfiguration = (
  scope: Construct,
  application: appconfig.Application,
  strategy: appconfig.DeploymentStrategy,
) =>
  new appconfig.HostedConfiguration(scope, 'FlagsConfiguration', {
    application,
    deploymentStrategy: strategy,
    name: 'checkout-flags',
    description: 'Feature flags for checkout',
    type: appconfig.ConfigurationType.FEATURE_FLAGS,
    content: appconfig.ConfigurationContent.fromFile(path.join(__dirname, '..', 'flags', 'flags.json')),
    deletionProtectionCheck: appconfig.DeletionProtectionCheck.BYPASS,
  });

const createInitFunction = (
  scope: Construct,
  application: appconfig.Application,
  strategy: appconfig.DeploymentStrategy,
) => {
  const stack = cdk.Stack.of(scope);
  const fn = new lambda.Function(scope, 'InitDeploymentFunction', {
    runtime: lambda.Runtime.NODEJS_22_X,
    handler: 'index.handler',
    code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda', 'init-flags')),
    timeout: cdk.Duration.minutes(1),
    logGroup: new logs.LogGroup(scope, 'InitDeploymentLogs', { retention: logs.RetentionDays.ONE_WEEK }),
  });
  const base = `arn:${stack.partition}:appconfig:${stack.region}:${stack.account}`;
  const appArn = `${base}:application/${application.applicationId}`;
  fn.addToRolePolicy(new iam.PolicyStatement({
    actions: ['appconfig:ListHostedConfigurationVersions', 'appconfig:StartDeployment'],
    resources: [appArn, `${appArn}/*`, `${base}:deploymentstrategy/${strategy.deploymentStrategyId}`],
  }));
  return fn;
};

const createDeploymentTrigger = (
  scope: Construct,
  fn: lambda.Function,
  parts: {
    application: appconfig.Application;
    environment: appconfig.Environment;
    strategy: appconfig.DeploymentStrategy;
    flags: appconfig.HostedConfiguration;
  },
) => {
  const provider = new cr.Provider(scope, 'InitDeploymentProvider', { onEventHandler: fn });
  const trigger = new cdk.CustomResource(scope, 'InitialDeployment', {
    serviceToken: provider.serviceToken,
    properties: {
      ApplicationId: parts.application.applicationId,
      EnvironmentId: parts.environment.environmentId,
      ConfigurationProfileId: parts.flags.configurationProfileId,
      DeploymentStrategyId: parts.strategy.deploymentStrategyId,
    },
  });
  trigger.node.addDependency(parts.environment, parts.strategy, parts.flags);
  return trigger;
};

export const createAppConfigResources = (scope: Construct) => {
  const application = createApplication(scope);
  const environment = createEnvironment(scope, application);
  const strategy = createDeploymentStrategy(scope);
  const flags = createFlagsConfiguration(scope, application, strategy);
  const fn = createInitFunction(scope, application, strategy);
  createDeploymentTrigger(scope, fn, { application, environment, strategy, flags });

  new cdk.CfnOutput(scope, 'ApplicationId', { value: application.applicationId });
  new cdk.CfnOutput(scope, 'EnvironmentId', { value: environment.environmentId });
  new cdk.CfnOutput(scope, 'ProfileId', { value: flags.configurationProfileId });
  new cdk.CfnOutput(scope, 'StrategyId', { value: strategy.deploymentStrategyId });
};
