import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { createAppConfigResources } from '../lib/appconfig-flags';
import { createFlagsSync } from '../lib/flags-sync';

const flagsFile = (names: string[]) =>
  JSON.stringify({
    version: '1',
    flags: Object.fromEntries(names.map((name) => [name, { name }])),
    values: Object.fromEntries(names.map((name) => [name, { enabled: false }])),
  });

// Build the AppConfig stack and the after-deploy stack the same way bin/appconfig-flags-cdk.ts does
const synth = (timestamp: string, flagsJson = flagsFile(['checkout'])) => {
  const app = new App();
  const flagStack = new Stack(app, 'FlagStack');
  const syncStack = new Stack(app, 'SyncStack');
  createFlagsSync(syncStack, createAppConfigResources(flagStack), timestamp, flagsJson);
  return { flagStack, syncStack, flagTemplate: Template.fromStack(flagStack), syncTemplate: Template.fromStack(syncStack) };
};

const customResourceProps = (template: Template) =>
  Object.values(template.findResources('AWS::CloudFormation::CustomResource'))[0].Properties;

describe('AppConfig stack', () => {
  it('contains only the AppConfig resources', () => {
    const types = Object.values(synth('t').flagTemplate.toJSON().Resources as Record<string, { Type: string }>)
      .map((r) => r.Type)
      .sort();
    expect(types).toEqual([
      'AWS::AppConfig::Application',
      'AWS::AppConfig::ConfigurationProfile',
      'AWS::AppConfig::DeploymentStrategy',
      'AWS::AppConfig::Environment',
      'AWS::AppConfig::HostedConfigurationVersion',
    ]);
  });

  it('seeds the profile with an empty flags document', () => {
    synth('t').flagTemplate.hasResourceProperties('AWS::AppConfig::HostedConfigurationVersion', {
      Content: JSON.stringify({ version: '1', flags: {}, values: {} }),
    });
  });

  it('does not change when a flag is added or the timestamp changes', () => {
    const before = synth('2025-01-01T00:00:00.000Z', flagsFile(['checkout'])).flagTemplate.toJSON();
    const after = synth('2025-01-02T00:00:00.000Z', flagsFile(['checkout', 'banner'])).flagTemplate.toJSON();
    expect(after).toEqual(before);
  });
});

describe('after-deploy stack', () => {
  it('passes the timestamp and the flags to the custom resource', () => {
    synth('2025-01-01T00:00:00.000Z').syncTemplate.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      Timestamp: '2025-01-01T00:00:00.000Z',
      Flags: flagsFile(['checkout']),
    });
  });

  it('gets the AppConfig IDs through cross-stack imports', () => {
    const props = customResourceProps(synth('t').syncTemplate);
    for (const name of ['ApplicationId', 'EnvironmentId', 'ConfigurationProfileId', 'DeploymentStrategyId']) {
      expect(props[name]).toHaveProperty('Fn::ImportValue');
    }
  });

  it('changes the custom resource on every deploy', () => {
    const first = customResourceProps(synth('2025-01-01T00:00:00.000Z').syncTemplate);
    const second = customResourceProps(synth('2025-01-02T00:00:00.000Z').syncTemplate);
    expect(second).not.toEqual(first);
  });

  it('deploys after the AppConfig stack', () => {
    const { flagStack, syncStack } = synth('t');
    expect(syncStack.dependencies).toContain(flagStack);
  });

  it('lets the Lambda create hosted versions', () => {
    const { Resources } = synth('t').syncTemplate.toJSON();
    const actions = Object.values(Resources as Record<string, { Type: string; Properties: any }>)
      .filter((r) => r.Type === 'AWS::IAM::Policy')
      .flatMap((r) => r.Properties.PolicyDocument.Statement.flatMap((s: { Action: string | string[] }) => s.Action));
    expect(actions).toEqual(
      expect.arrayContaining(['appconfig:GetHostedConfigurationVersion', 'appconfig:CreateHostedConfigurationVersion']),
    );
  });
});
