# appconfig-flags-cdk

AWS CDK (TypeScript) project that sets up AWS AppConfig feature flags with L2 constructs:

- an application (`checkout-service`)
- an environment (`dev`)
- a deployment strategy (linear, 50% per step over 2 minutes, 2 minute bake)
- a feature flag profile (`checkout-flags`) with one example flag, `new-checkout-flow`

The flag is defined in `flags/flags.json` and starts as `enabled: false`. A Lambda function starts the first deployment. You turn the flag on manually afterwards.

The full step-by-step walkthrough is in `guide-appconfig-feature-flags-cdk-l2.md` in the parent folder.

## Project layout

```
bin/appconfig-flags-cdk.ts    App entry: creates a plain cdk.Stack and calls the function below
lib/appconfig-flags.ts        Functions that create each resource (no classes)
flags/flags.json              Flag name, description, attributes, and value (default off)
lambda/init-flags/index.mjs   Init Lambda: starts the first deployment (Create event only)
```

## How it works

1. `cdk deploy` reads `flags/flags.json` and creates the profile and version 1 with `enabled: false`.
2. A CloudFormation custom resource invokes the init Lambda once. The Lambda starts a deployment of the latest version to `dev`.
3. You enable the flag manually (see below). Later `cdk deploy` runs never deploy over your change.

If you edit `flags/flags.json` afterwards, CDK creates a new version but does not deploy it. Deploy it yourself with the CLI commands below.

## Prerequisites

- Node.js 20 or later
- AWS CLI v2 and `jq`
- An AWS account with credentials configured (not needed for `synth`)

## Commands

```bash
npm install          # install dependencies
npm run build        # type-check the code
npm run synth        # generate the CloudFormation template (no AWS account needed)
npm run diff         # compare with the deployed stack
npm run deploy       # deploy (needs credentials)
npm run destroy      # delete everything
```

First deploy in a new account and Region:

```bash
aws configure                # or: aws configure sso
npx cdk bootstrap            # once per account and Region
npm run deploy
```

The stack outputs `ApplicationId`, `EnvironmentId`, `ProfileId`, and `StrategyId`. Save them:

```bash
APP_ID=<ApplicationId>
ENV_ID=<EnvironmentId>
PROFILE_ID=<ProfileId>
STRATEGY_ID=<StrategyId>
```

## Read the flag

```bash
TOKEN=$(aws appconfigdata start-configuration-session \
  --application-identifier checkout-service \
  --environment-identifier dev \
  --configuration-profile-identifier checkout-flags \
  --query InitialConfigurationToken --output text)

aws appconfigdata get-latest-configuration --configuration-token "$TOKEN" flags-out.json
cat flags-out.json
```

Wait for the first rollout (about 4 minutes) before reading. An empty file means the deployment has not reached your session yet.

## Turn the flag on

Console: AppConfig > `checkout-service` > `checkout-flags` > `new-checkout-flow`, enable it, save, then start a deployment to `dev`.

CLI:

```bash
# Copy the file with enabled = true
jq '.values["new-checkout-flow"].enabled = true' flags/flags.json > flags-on.json

# Create a new version and capture its number
VERSION=$(aws appconfig create-hosted-configuration-version \
  --application-id $APP_ID \
  --configuration-profile-id $PROFILE_ID \
  --content-type "application/json" \
  --content fileb://flags-on.json \
  --query VersionNumber --output text \
  version-out.json)

# Deploy it
aws appconfig start-deployment \
  --application-id $APP_ID \
  --environment-id $ENV_ID \
  --configuration-profile-id $PROFILE_ID \
  --deployment-strategy-id $STRATEGY_ID \
  --configuration-version "$VERSION"
```

## Notes

- `DeletionProtectionCheck.BYPASS` is set on the profile so `cdk destroy` works in dev. Remove it for production.
- Only one AppConfig deployment can run per environment at a time. A `ConflictException` means one is still in progress.
- Status: `npm run build` and `npm run synth` pass. The stack has not been deployed.
