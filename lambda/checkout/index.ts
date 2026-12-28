// Demo handler: reads one feature flag through the AppConfig extension layer and returns its value.
// The extension runs next to the function, caches the flags and refreshes them in the background,
// so this call never leaves the Lambda sandbox.

// Value of the new-checkout-flow flag as defined in flags/flags.json
export type CheckoutFlag = { enabled: boolean; maxItems?: number; bannerText?: string };

// Read the configuration the function was deployed with; fail early if any of it is missing
const settings = () => {
  const names = ['APPCONFIG_APPLICATION_ID', 'APPCONFIG_ENVIRONMENT_ID', 'APPCONFIG_PROFILE_ID', 'FLAG_NAME'] as const;
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  return {
    application: process.env.APPCONFIG_APPLICATION_ID!,
    environment: process.env.APPCONFIG_ENVIRONMENT_ID!,
    profile: process.env.APPCONFIG_PROFILE_ID!,
    flag: process.env.FLAG_NAME!,
    // The extension listens on 2772 unless the port is changed with this variable
    port: process.env.AWS_APPCONFIG_EXTENSION_HTTP_PORT ?? '2772',
  };
};

// Local extension URL for a single flag (?flag= returns that flag's value instead of the whole profile)
export const flagUrl = ({ application, environment, profile, flag, port }: ReturnType<typeof settings>) =>
  `http://localhost:${port}/applications/${encodeURIComponent(application)}` +
  `/environments/${encodeURIComponent(environment)}` +
  `/configurations/${encodeURIComponent(profile)}?flag=${encodeURIComponent(flag)}`;

// Fetch the flag value from the extension
const readFlag = async (url: string): Promise<CheckoutFlag> => {
  const response = await fetch(url);
  // 404 usually means the flag does not exist yet or no deployment has reached the environment
  if (!response.ok) throw new Error(`AppConfig extension returned ${response.status}: ${await response.text()}`);
  return response.json() as Promise<CheckoutFlag>;
};

export const handler = async () => {
  const config = settings();
  const value = await readFlag(flagUrl(config));
  console.log('Flag', config.flag, JSON.stringify(value));

  // Demo response: what the checkout would do with the flag
  return {
    flag: config.flag,
    enabled: value.enabled,
    maxItems: value.maxItems,
    bannerText: value.bannerText,
    checkout: value.enabled ? 'new' : 'classic',
  };
};
