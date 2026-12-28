import { AppConfigClient } from '@aws-sdk/client-appconfig';
import type { CloudFormationCustomResourceEvent } from 'aws-lambda';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addMissingFlags, handler, type FlagsDocument } from '../lambda/init-flags/index';

const flagDef = (description: string) => ({ name: description, description });

// What flags.json contains: two flags with their default values
const desired: FlagsDocument = {
  version: '1',
  flags: { checkout: flagDef('checkout'), banner: flagDef('banner') },
  values: { checkout: { enabled: false }, banner: { enabled: true, text: 'Hi' } },
};

const event = (RequestType: string) =>
  ({
    RequestType,
    PhysicalResourceId: 'profile-initial-deployment',
    ResourceProperties: {
      ApplicationId: 'app',
      EnvironmentId: 'env',
      ConfigurationProfileId: 'profile',
      DeploymentStrategyId: 'strategy',
      Flags: JSON.stringify(desired),
    },
  }) as unknown as CloudFormationCustomResourceEvent;

type Sent = { constructor: { name: string }; input: Record<string, unknown> };

// Fake AppConfig: the profile has versions 1..latest, the latest holding `live`
const mockAppConfig = (live: FlagsDocument, latest = 2) =>
  vi.spyOn(AppConfigClient.prototype, 'send').mockImplementation((async (command: Sent) => {
    switch (command.constructor.name) {
      case 'ListHostedConfigurationVersionsCommand':
        return { Items: Array.from({ length: latest }, (_, i) => ({ VersionNumber: i + 1 })) };
      case 'GetHostedConfigurationVersionCommand':
        return { Content: new TextEncoder().encode(JSON.stringify(live)) };
      case 'CreateHostedConfigurationVersionCommand':
        return { VersionNumber: latest + 1 };
      case 'StartDeploymentCommand':
        return { DeploymentNumber: 7 };
      default:
        throw new Error(`Unexpected command ${command.constructor.name}`);
    }
  }) as never);

const sent = (spy: ReturnType<typeof mockAppConfig>, name: string) =>
  spy.mock.calls.map(([command]) => command as unknown as Sent).filter((c) => c.constructor.name === name);

const createdContent = (spy: ReturnType<typeof mockAppConfig>) =>
  JSON.parse(new TextDecoder().decode(sent(spy, 'CreateHostedConfigurationVersionCommand')[0].input.Content as Uint8Array));

afterEach(() => vi.restoreAllMocks());

describe('addMissingFlags', () => {
  it('adds only missing flags and keeps live values', () => {
    const live: FlagsDocument = {
      version: '1',
      flags: { checkout: flagDef('checkout') },
      values: { checkout: { enabled: true } }, // changed manually in the console
    };
    const { added, merged } = addMissingFlags(live, desired);
    expect(added).toEqual(['banner']);
    expect(merged.values).toEqual({ checkout: { enabled: true }, banner: { enabled: true, text: 'Hi' } });
  });

  it('keeps live flags that were removed from flags.json', () => {
    const live: FlagsDocument = { version: '1', flags: { old: flagDef('old') }, values: { old: { enabled: true } } };
    const { merged } = addMissingFlags(live, desired);
    expect(Object.keys(merged.flags)).toEqual(['old', 'checkout', 'banner']);
    expect(merged.values.old).toEqual({ enabled: true });
  });
});

describe('handler', () => {
  it('first deploy fills the empty profile and deploys it', async () => {
    const spy = mockAppConfig({ version: '1', flags: {}, values: {} }, 1);
    const result = await handler(event('Create'));
    expect(createdContent(spy)).toEqual(desired);
    expect(sent(spy, 'CreateHostedConfigurationVersionCommand')[0].input.LatestVersionNumber).toBe(1);
    expect(sent(spy, 'StartDeploymentCommand')[0].input).toMatchObject({ ConfigurationVersion: '2', EnvironmentId: 'env' });
    expect(result).toEqual({ PhysicalResourceId: 'profile-initial-deployment', Data: { AddedFlags: 'checkout,banner' } });
  });

  it('Update adds a new flag on top of the latest version without touching live values', async () => {
    const spy = mockAppConfig({ version: '1', flags: { checkout: flagDef('checkout') }, values: { checkout: { enabled: true } } }, 4);
    await handler(event('Update'));
    expect(sent(spy, 'GetHostedConfigurationVersionCommand')[0].input.VersionNumber).toBe(4);
    expect(createdContent(spy).values).toEqual({ checkout: { enabled: true }, banner: { enabled: true, text: 'Hi' } });
    expect(sent(spy, 'StartDeploymentCommand')[0].input.ConfigurationVersion).toBe('5');
  });

  it('Update with no new flags creates and deploys nothing', async () => {
    const spy = mockAppConfig(desired);
    const result = await handler(event('Update'));
    expect(sent(spy, 'CreateHostedConfigurationVersionCommand')).toHaveLength(0);
    expect(sent(spy, 'StartDeploymentCommand')).toHaveLength(0);
    expect(result).toEqual({ PhysicalResourceId: 'profile-initial-deployment', Data: { AddedFlags: 'none' } });
  });

  it('Delete calls nothing', async () => {
    const spy = mockAppConfig(desired);
    await handler(event('Delete'));
    expect(spy).not.toHaveBeenCalled();
  });

  it('fails when the profile has no versions', async () => {
    mockAppConfig(desired, 0);
    await expect(handler(event('Create'))).rejects.toThrow('No hosted configuration version');
  });
});
