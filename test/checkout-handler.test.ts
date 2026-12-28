import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handler } from '../lambda/checkout/index';

// Fake the extension's local endpoint by replacing global fetch
const mockExtension = (status: number, body: unknown) => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

beforeEach(() => {
  vi.stubEnv('APPCONFIG_APPLICATION_ID', 'app-id');
  vi.stubEnv('APPCONFIG_ENVIRONMENT_ID', 'env-id');
  vi.stubEnv('APPCONFIG_PROFILE_ID', 'profile-id');
  vi.stubEnv('FLAG_NAME', 'new-checkout-flow');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('checkout handler', () => {
  it('reads the single flag from the extension on port 2772', async () => {
    const fetchMock = mockExtension(200, { enabled: false, maxItems: 25, bannerText: 'Try it' });
    await handler();
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:2772/applications/app-id/environments/env-id/configurations/profile-id?flag=new-checkout-flow',
    );
  });

  it('uses the port from AWS_APPCONFIG_EXTENSION_HTTP_PORT when set', async () => {
    vi.stubEnv('AWS_APPCONFIG_EXTENSION_HTTP_PORT', '3000');
    const fetchMock = mockExtension(200, { enabled: false });
    await handler();
    expect(fetchMock.mock.calls[0]).toEqual([expect.stringMatching(/^http:\/\/localhost:3000\//)]);
  });

  it('returns the flag value and the classic checkout when disabled', async () => {
    mockExtension(200, { enabled: false, maxItems: 25, bannerText: 'Try it' });
    expect(await handler()).toEqual({
      flag: 'new-checkout-flow',
      enabled: false,
      maxItems: 25,
      bannerText: 'Try it',
      checkout: 'classic',
    });
  });

  it('returns the new checkout when enabled', async () => {
    mockExtension(200, { enabled: true, maxItems: 50 });
    expect(await handler()).toMatchObject({ enabled: true, maxItems: 50, checkout: 'new' });
  });

  it('fails with the extension status when the flag is not available', async () => {
    mockExtension(404, { message: 'not found' });
    await expect(handler()).rejects.toThrow('AppConfig extension returned 404');
  });

  it('fails early when an environment variable is missing', async () => {
    vi.stubEnv('APPCONFIG_PROFILE_ID', '');
    mockExtension(200, { enabled: true });
    await expect(handler()).rejects.toThrow('Missing environment variables: APPCONFIG_PROFILE_ID');
  });
});
