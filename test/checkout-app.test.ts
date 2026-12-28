import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EXTENSION_LAYER_PARAMETER } from '../lib/checkout-app';
import { createStacks } from '../lib/create-stacks';

// Build all three stacks exactly as bin/appconfig-flags-cdk.ts does
const synth = () => {
  const stacks = createStacks(new App(), { timestamp: 't', flagsJson: '{"version":"1","flags":{},"values":{}}' });
  return { ...stacks, template: Template.fromStack(stacks.appStack) };
};

// The demo function, told apart from the provider's own Lambda by its environment variables
const checkoutFunction = (template: Template) => {
  const fns = template.findResources('AWS::Lambda::Function', {
    Properties: { Environment: { Variables: { FLAG_NAME: 'new-checkout-flow' } } },
  });
  expect(Object.keys(fns)).toHaveLength(1);
  return Object.values(fns)[0].Properties;
};

describe('checkout app stack', () => {
  it('runs on arm64 with the extension layer resolved from SSM', () => {
    const { template } = synth();
    const fn = checkoutFunction(template);
    expect(fn.Architectures).toEqual(['arm64']);
    expect(fn.Layers).toHaveLength(1);
    // valueForStringParameter becomes a CloudFormation parameter with the SSM path as default
    template.hasParameter('*', { Type: 'AWS::SSM::Parameter::Value<String>', Default: EXTENSION_LAYER_PARAMETER });
  });

  it('gets the AppConfig IDs from the flag stack through cross-stack imports', () => {
    const { template } = synth();
    const vars = checkoutFunction(template).Environment.Variables;
    for (const name of ['APPCONFIG_APPLICATION_ID', 'APPCONFIG_ENVIRONMENT_ID', 'APPCONFIG_PROFILE_ID']) {
      expect(vars[name]).toHaveProperty('Fn::ImportValue');
    }
  });

  it('can only read the flags profile in the flags environment', () => {
    const { template } = synth();
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ['appconfig:StartConfigurationSession', 'appconfig:GetLatestConfiguration'],
            Resource: Match.objectLike({ 'Fn::Join': Match.anyValue() }),
          }),
        ]),
      },
    });
    const policies = JSON.stringify(template.findResources('AWS::IAM::Policy'));
    expect(policies).toContain('/configuration/');
    expect(policies).not.toContain('configuration/*');
  });

  it('deploys in order: AppConfig stack, after-deploy stack, app stack', () => {
    const { flagStack, syncStack, appStack } = synth();
    expect(flagStack.dependencies).toEqual([]);
    expect(syncStack.dependencies).toEqual([flagStack]);
    expect(appStack.dependencies).toEqual(expect.arrayContaining([flagStack, syncStack]));
  });
});
