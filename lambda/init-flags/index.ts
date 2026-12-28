import {
  AppConfigClient,
  CreateHostedConfigurationVersionCommand,
  GetHostedConfigurationVersionCommand,
  paginateListHostedConfigurationVersions,
  StartDeploymentCommand,
} from '@aws-sdk/client-appconfig';
import type { CloudFormationCustomResourceEvent } from 'aws-lambda';

// Created once per Lambda container and reused across invocations
const appconfig = new AppConfigClient({});

// AppConfig feature flags document: flag definitions plus their current values
export type FlagsDocument = {
  version: string;
  flags: Record<string, unknown>;
  values: Record<string, unknown>;
};

// The two IDs every hosted version call needs
type Profile = { ApplicationId: string; ConfigurationProfileId: string };

// Return the highest version number of the profile, or undefined if there is none
const latestVersion = async ({ ApplicationId, ConfigurationProfileId }: Profile) => {
  const versions: number[] = [];
  // The paginator follows NextToken until the last page
  const pages = paginateListHostedConfigurationVersions({ client: appconfig }, { ApplicationId, ConfigurationProfileId });
  for await (const page of pages) {
    for (const { VersionNumber } of page.Items ?? []) {
      if (VersionNumber !== undefined) versions.push(VersionNumber);
    }
  }
  return versions.length ? Math.max(...versions) : undefined;
};

// Read and parse the content of one hosted version
const readVersion = async (profile: Profile, VersionNumber: number): Promise<FlagsDocument> => {
  const { Content } = await appconfig.send(new GetHostedConfigurationVersionCommand({ ...profile, VersionNumber }));
  // Content comes back as bytes; decode to text, then parse the JSON
  const doc = JSON.parse(new TextDecoder().decode(Content));
  // Fill in missing sections so the merge below can rely on them
  return { version: doc.version ?? '1', flags: doc.flags ?? {}, values: doc.values ?? {} };
};

// Add the flags that exist in `desired` but not in `live`, with their default values.
// Flags already live keep their current definition and value; flags missing from `desired` stay.
export const addMissingFlags = (live: FlagsDocument, desired: FlagsDocument) => {
  // Names of the flags in flags.json that AppConfig doesn't have yet
  const added = Object.keys(desired.flags).filter((name) => !(name in live.flags));

  // Start from the live document and add only the new flags on top
  const merged: FlagsDocument = {
    version: live.version,
    flags: { ...live.flags, ...Object.fromEntries(added.map((name) => [name, desired.flags[name]])) },
    values: {
      ...live.values,
      // A flag may have no entry in `values`; skip it instead of writing undefined
      ...Object.fromEntries(added.filter((name) => name in desired.values).map((name) => [name, desired.values[name]])),
    },
  };
  return { added, merged };
};

// Create and Update: add new flags from flags.json to the live config and deploy them
const syncFlags = async (props: Record<string, string>) => {
  // 1. Read the IDs and the flags.json content passed by the custom resource
  const { ApplicationId, EnvironmentId, ConfigurationProfileId, DeploymentStrategyId, Flags } = props;
  const profile = { ApplicationId, ConfigurationProfileId };
  // Same ID on every Update, so CloudFormation never treats the resource as replaced
  const PhysicalResourceId = `${ConfigurationProfileId}-initial-deployment`;

  // 2. Find the latest hosted version. It holds the live flags, including values changed in the console.
  const version = await latestVersion(profile);
  if (version === undefined) throw new Error('No hosted configuration version found for the profile');

  // 3. Compare it with flags.json and add the flags that are missing
  const { added, merged } = addMissingFlags(await readVersion(profile, version), JSON.parse(Flags));

  // 4. No new flags: leave AppConfig untouched
  if (added.length === 0) {
    console.log('No new flags, nothing to deploy');
    // 'none' rather than '': CloudFormation outputs can't be empty
    return { PhysicalResourceId, Data: { AddedFlags: 'none' } };
  }

  // 5. Save the merged document as a new hosted version
  console.log('Adding flags', added);
  const created = await appconfig.send(
    new CreateHostedConfigurationVersionCommand({
      ...profile,
      Content: new TextEncoder().encode(JSON.stringify(merged)),
      ContentType: 'application/json',
      LatestVersionNumber: version, // fails if someone created a version in between
      Description: `Added flags: ${added.join(', ')}`.slice(0, 1024), // AppConfig limit is 1024 characters
    }),
  );

  // 6. Deploy the new version to the environment.
  // Asynchronous: returns while the rollout runs
  await appconfig.send(
    new StartDeploymentCommand({
      ...profile,
      EnvironmentId,
      DeploymentStrategyId,
      ConfigurationVersion: String(created.VersionNumber),
      Description: 'New flags added by init Lambda',
    }),
  );

  // 7. Report the added flags back to CloudFormation (readable with getAtt('AddedFlags'))
  return { PhysicalResourceId, Data: { AddedFlags: added.join(',') } };
};

// Delete does nothing: the AppConfig resources are removed by the stack itself
const passThrough = async (event: { PhysicalResourceId?: string }) => ({ PhysicalResourceId: event.PhysicalResourceId });

// Entry point called by the custom resource provider for every CloudFormation event
export const handler = async (event: CloudFormationCustomResourceEvent) => {
  // Log the event without ResponseURL, a presigned URL that should not end up in logs
  console.log('Event', JSON.stringify({ ...event, ResponseURL: undefined }));

  // Route by event type
  switch (event.RequestType) {
    case 'Create':
    case 'Update': return syncFlags(event.ResourceProperties);
    case 'Delete': return passThrough(event);
    default: throw new Error(`Unsupported request type ${(event as { RequestType: string }).RequestType}`);
  }
};
