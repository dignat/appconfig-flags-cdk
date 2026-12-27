import {
  AppConfigClient,
  ListHostedConfigurationVersionsCommand,
  StartDeploymentCommand,
} from '@aws-sdk/client-appconfig';

const appconfig = new AppConfigClient({});

// Return the highest version number of the profile, or undefined if there is none
const latestVersion = async (ApplicationId, ConfigurationProfileId) => {
  let NextToken;
  let latest;
  do {
    const page = await appconfig.send(
      new ListHostedConfigurationVersionsCommand({ ApplicationId, ConfigurationProfileId, NextToken }),
    );
    for (const { VersionNumber } of page.Items ?? []) {
      if (latest === undefined || VersionNumber > latest) latest = VersionNumber;
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return latest;
};

const onCreate = async (props) => {
  const { ApplicationId, EnvironmentId, ConfigurationProfileId, DeploymentStrategyId } = props;
  const physicalId = `${ConfigurationProfileId}-initial-deployment`;

  const version = await latestVersion(ApplicationId, ConfigurationProfileId);
  if (version === undefined) throw new Error('No hosted configuration version found for the profile');

  // Asynchronous: returns while the rollout runs
  const deployment = await appconfig.send(
    new StartDeploymentCommand({
      ApplicationId,
      EnvironmentId,
      ConfigurationProfileId,
      DeploymentStrategyId,
      ConfigurationVersion: String(version),
      Description: 'Initial flag deployment from init Lambda',
    }),
  );

  return { PhysicalResourceId: physicalId, Data: { DeploymentNumber: String(deployment.DeploymentNumber) } };
};

// Update and Delete do nothing: the flag value is managed manually after the first deploy
const passThrough = async (event) => ({ PhysicalResourceId: event.PhysicalResourceId });

export const handler = async (event) => {
  console.log('Event', JSON.stringify({ ...event, ResponseURL: undefined }));
  switch (event.RequestType) {
    case 'Create': return onCreate(event.ResourceProperties);
    case 'Update':
    case 'Delete': return passThrough(event);
    default: throw new Error(`Unsupported request type ${event.RequestType}`);
  }
};
