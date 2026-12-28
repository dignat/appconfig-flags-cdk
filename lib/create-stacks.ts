import { App, Stack, type Environment } from 'aws-cdk-lib';
import { createAppConfigResources } from './appconfig-flags';
import { createCheckoutApp } from './checkout-app';
import { createFlagsSync } from './flags-sync';

// Create the three stacks in deploy order. timestamp and flagsJson are optional so tests can control them.
export const createStacks = (
  app: App,
  options: { env?: Environment; timestamp?: string; flagsJson?: string } = {},
) => {
  const { env, timestamp, flagsJson } = options;

  // 1. AppConfig stack: application, environment, strategy and empty profile. Unchanged after the first deploy.
  //    The ID is kept so an existing deployment is updated, not recreated.
  const flagStack = new Stack(app, 'AppconfigFlagsStack', { env });
  const flagResources = createAppConfigResources(flagStack);

  // 2. After-deploy stack: init Lambda and custom resource. Updated on every deploy because of the timestamp.
  //    Importing the AppConfig IDs makes CDK deploy it after the AppConfig stack.
  const syncStack = new Stack(app, 'FlagsSyncStack', { env });
  createFlagsSync(syncStack, flagResources, timestamp, flagsJson);

  // 3. App stack: the demo Lambda that reads the flags.
  //    It only imports from the AppConfig stack; the explicit dependency makes it wait for the flags too.
  const appStack = new Stack(app, 'CheckoutAppStack', { env });
  createCheckoutApp(appStack, flagResources);
  appStack.addStackDependency(syncStack, 'Read flags only after the after-deploy stack has added them');

  return { flagStack, syncStack, appStack };
};
