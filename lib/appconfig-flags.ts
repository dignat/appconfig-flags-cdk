import { CfnOutput, Duration } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import {
  Application,
  ConfigurationContent,
  ConfigurationType,
  DeletionProtectionCheck,
  DeploymentStrategy,
  Environment,
  HostedConfiguration,
  RolloutStrategy,
} from 'aws-cdk-lib/aws-appconfig';

// AppConfig stack: application, environment, deployment strategy and profile.
// Created on the first deploy; later deploys find no changes and leave it untouched.
// The flags themselves are added by the after-deploy stack in lib/flags-sync.ts.

// Feature flags document with no flags. The profile is created with this content and it never changes,
// so CloudFormation never replaces the live flags.
const EMPTY_FLAGS = { version: '1', flags: {}, values: {} };

// AppConfig application: the top-level container for the environment and the flags profile
const createApplication = (scope: Construct) =>
  new Application(scope, 'Application', {
    applicationName: 'checkout-service',
    description: 'Feature flags for the checkout service',
  });

// Environment the flags are deployed to; clients read the flags from here
const createEnvironment = (scope: Construct, application: Application) =>
  new Environment(scope, 'DevEnvironment', {
    application,
    environmentName: 'dev',
    description: 'Development environment',
  });

// How a deployment rolls out: 50% of targets per step over 2 minutes,
// then 2 minutes of bake time during which AppConfig can roll back
const createDeploymentStrategy = (scope: Construct) =>
  new DeploymentStrategy(scope, 'LinearStrategy', {
    deploymentStrategyName: 'linear-50-percent-2min',
    description: 'Roll out 50% of targets per step over 2 minutes, then bake 2 minutes',
    rolloutStrategy: RolloutStrategy.linear({
      growthFactor: 50,
      deploymentDuration: Duration.minutes(2),
      finalBakeTime: Duration.minutes(2),
    }),
  });

// Feature flags configuration profile plus its first hosted version (the empty document).
// No deployTo, so CDK does not deploy it; the after-deploy stack deploys once it has added flags.
const createFlagsConfiguration = (
  scope: Construct,
  application: Application,
  strategy: DeploymentStrategy,
) =>
  new HostedConfiguration(scope, 'FlagsConfiguration', {
    application,
    deploymentStrategy: strategy,
    name: 'checkout-flags',
    description: 'Feature flags for checkout',
    // FEATURE_FLAGS makes AppConfig validate the content against the feature flags schema
    type: ConfigurationType.FEATURE_FLAGS,
    // Fixed empty document: the profile never changes after the first deploy.
    // The init Lambda adds the flags from flags.json, so manual value changes survive.
    content: ConfigurationContent.fromInlineJson(JSON.stringify(EMPTY_FLAGS)),
    // Lets the stack delete the profile even if it was used recently
    deletionProtectionCheck: DeletionProtectionCheck.BYPASS,
  });

// Build the AppConfig stack and return its resources for the other stacks
export const createAppConfigResources = (scope: Construct) => {
  // 1. AppConfig resources: created once, they don't change on later deploys
  const application = createApplication(scope);
  const environment = createEnvironment(scope, application);
  const strategy = createDeploymentStrategy(scope);
  const flags = createFlagsConfiguration(scope, application, strategy);

  // 2. IDs printed after deploy, needed by manual AppConfig CLI calls
  new CfnOutput(scope, 'ApplicationId', { value: application.applicationId });
  new CfnOutput(scope, 'EnvironmentId', { value: environment.environmentId });
  new CfnOutput(scope, 'ProfileId', { value: flags.configurationProfileId });
  new CfnOutput(scope, 'StrategyId', { value: strategy.deploymentStrategyId });

  // 3. Returned so the other stacks can use them (CDK turns them into cross-stack references)
  return { application, environment, strategy, flags };
};

// What the after-deploy stack and the app stack need from the AppConfig stack
export type FlagResources = ReturnType<typeof createAppConfigResources>;
