# appconfig-flags-cdk

AWS CDK (TypeScript) project that sets up AWS AppConfig feature flags with L2 constructs:

- an application (`checkout-service`)
- an environment (`dev`)
- a deployment strategy (linear, 50% per step over 2 minutes, 2 minute bake)
- a feature flag profile (`checkout-flags`)
- an after-deploy stack with an init Lambda, run by a custom resource on every deploy, that adds new flags from `flags/flags.json`
- a demo checkout Lambda, in its own stack, that reads a flag through the AppConfig extension layer

`flags/flags.json` lists the flags and their default values. It ships with one example flag, `new-checkout-flow`, which starts as `enabled: false`. After a flag is live, its value belongs to AppConfig. You change it in the console or with the CLI, and later deploys don't overwrite it.

The full step-by-step walkthrough is in `guide-appconfig-feature-flags-cdk-l2.md` in the parent folder.

## Project layout

```
bin/appconfig-flags-cdk.ts        App entry: calls createStacks with the account and Region
lib/create-stacks.ts              Creates the three stacks and sets their deploy order
lib/appconfig-flags.ts            AppConfig stack: application, environment, strategy, empty profile (no classes)
lib/flags-sync.ts                 After-deploy stack: init Lambda and the custom resource that runs it
lib/checkout-app.ts               App stack: demo checkout Lambda with the AppConfig extension layer
flags/flags.json                  Flag definitions and default values
lambda/init-flags/index.ts        Init Lambda (TypeScript, bundled by esbuild through NodejsFunction)
lambda/checkout/index.ts          Demo checkout Lambda: reads new-checkout-flow from the extension
test/stack.test.ts                Template tests for the AppConfig and after-deploy stacks
test/handler.test.ts              Init Lambda tests with a mocked AppConfig client
test/checkout-app.test.ts         Template tests for the app stack and the deploy order
test/checkout-handler.test.ts     Checkout Lambda tests with a mocked extension endpoint
```

## Stacks

`npm run deploy` deploys all three stacks in this order. CloudFormation only updates a stack when its template changed.

| Order | Stack | Contains | On later deploys |
|---|---|---|---|
| 1 | `AppconfigFlagsStack` | Application, environment, deployment strategy, empty profile, ID outputs | No changes, so the CLI skips it |
| 2 | `FlagsSyncStack` | Init Lambda, provider and custom resource, `AddedFlags` output | Always updated, because of the custom resource's `Timestamp` |
| 3 | `CheckoutAppStack` | Demo checkout Lambda | Updated only when the app changes |

How the order is set:
- `FlagsSyncStack` and `CheckoutAppStack` import the AppConfig IDs from `AppconfigFlagsStack`. CDK turns the objects passed between stacks into CloudFormation exports and imports, and deploys the exporting stack first.
- `lib/create-stacks.ts` also makes `CheckoutAppStack` depend on `FlagsSyncStack`, so on a fresh deploy the flags are added before the app that reads them.

Passing objects keeps the IAM policies scoped to the exact application, environment and profile. In return, CloudFormation won't let you replace or delete those resources while the other stacks import them. They are meant to stay the same after the first deploy, so this rarely matters. If you ever need to replace one, remove the imports from the other stacks first, deploy, then change the AppConfig stack.

## How it works

1. `AppconfigFlagsStack` creates the profile with an empty flags document. Its template never changes, so CloudFormation never overwrites the live flags.
2. On every deploy, the custom resource in `FlagsSyncStack` passes two properties to the init Lambda: the content of `flags/flags.json` and a `Timestamp`. The timestamp changes on every synth, so CloudFormation always sends an Update, and the Lambda always runs.
3. The Lambda then:
   1. Reads the latest hosted version, which holds the live flags.
   2. Adds the flags from `flags.json` that are not live yet, with their default values.
   3. If it added any, creates a new hosted version and deploys it to `dev`. If nothing is new, it does nothing.
4. `FlagsSyncStack` outputs `AddedFlags`: the names of the flags added by this deploy, or `none`.

The Lambda only starts the AppConfig rollout, which takes about 4 minutes. The deploy finishes before the new flags reach `dev`.

What this means in practice:

| You change in `flags.json` | Result on the next deploy |
|---|---|
| Add a new flag | Added with its default value and deployed |
| Edit an existing flag's value or attributes | No effect: change it in AppConfig instead |
| Remove a flag | No effect: the flag stays in AppConfig until you delete it there |

The new version is created with `LatestVersionNumber`. If someone creates a version in the console while the Lambda runs, AppConfig rejects the Lambda's version and the `FlagsSyncStack` deploy rolls back instead of overwriting their change. Run the deploy again.

## How the checkout Lambda reads flags

The checkout Lambda runs on arm64 with the AWS-managed AppConfig extension layer. The extension runs next to the function, polls AppConfig in the background (every 45 seconds by default) and serves the cached flags on `localhost:2772`. The handler reads one flag with:

```
GET http://localhost:2772/applications/<app>/environments/<env>/configurations/<profile>?flag=new-checkout-flow
```

It gets the IDs from the `APPCONFIG_APPLICATION_ID`, `APPCONFIG_ENVIRONMENT_ID` and `APPCONFIG_PROFILE_ID` environment variables, which come from the AppConfig stack. Its role can only call `appconfig:StartConfigurationSession` and `appconfig:GetLatestConfiguration` on that one profile in that one environment.

The layer ARN is not hard-coded. AWS publishes the latest one as the public SSM parameter `/aws/service/aws-appconfig/lambda-extension/arm64/latest` in every commercial Region, and CloudFormation resolves it at deploy time. The same code works in eu-west-1, eu-west-2 or any other Region. The trade-off is that the layer is not pinned: each deploy picks up the newest extension version. To pin it, replace the parameter in `lib/checkout-app.ts` with a fixed ARN from the [extension versions page](https://docs.aws.amazon.com/appconfig/latest/userguide/appconfig-integration-lambda-extensions-versions.html).

## Prerequisites

- Node.js 20 or later
- AWS CLI v2 and `jq`
- An AWS account with credentials configured (not needed for `synth` or tests)

## Commands

```bash
npm install          # install dependencies (includes esbuild for bundling the Lambda)
npm run build        # type-check the stack, the Lambda and the tests
npm test             # run the tests (vitest)
npm run synth        # generate the CloudFormation template (no AWS account needed)
npm run diff         # compare with the deployed stacks
npm run deploy       # deploy all three stacks in order (needs credentials)
npm run destroy      # delete all three stacks
```

First deploy in a new account and Region:

```bash
aws configure                # or: aws configure sso
npx cdk bootstrap            # once per account and Region
npm run deploy
```

To deploy to Ireland, set the Region first, for example `export AWS_REGION=eu-west-1`, or set it in your AWS profile.

`AppconfigFlagsStack` outputs `ApplicationId`, `EnvironmentId`, `ProfileId` and `StrategyId`. `CheckoutAppStack` outputs `CheckoutFunctionName`. Save them:

```bash
APP_ID=<ApplicationId>
ENV_ID=<EnvironmentId>
PROFILE_ID=<ProfileId>
STRATEGY_ID=<StrategyId>
FUNCTION_NAME=<CheckoutFunctionName>
```

## Call the checkout Lambda

```bash
aws lambda invoke --function-name "$FUNCTION_NAME" out.json && cat out.json
```

With the default flag you get:

```json
{"flag":"new-checkout-flow","enabled":false,"maxItems":25,"bannerText":"Try our new checkout","checkout":"classic"}
```

After you turn the flag on and the deployment finishes, `enabled` becomes `true` and `checkout` becomes `new`. A warm function can take up to 45 more seconds to see the change, the extension's poll interval. A 404 error means the first deployment has not reached the environment yet.

## Add a flag

1. Add the flag to `flags` and its default to `values` in `flags/flags.json`.
2. Run `npm run deploy`.

The deploy prints the new names in the `FlagsSyncStack.AddedFlags` output, and the Lambda's CloudWatch log shows `Adding flags [...]`.

## Read the flags

```bash
TOKEN=$(aws appconfigdata start-configuration-session \
  --application-identifier checkout-service \
  --environment-identifier dev \
  --configuration-profile-identifier checkout-flags \
  --query InitialConfigurationToken --output text)

aws appconfigdata get-latest-configuration --configuration-token "$TOKEN" flags-out.json
cat flags-out.json
```

Wait for the rollout (about 4 minutes) before reading. An empty file means the deployment has not reached your session yet.

## Turn a flag on

Console: AppConfig > `checkout-service` > `checkout-flags` > `new-checkout-flow`, enable it, save, then start a deployment to `dev`.

CLI: start from the latest live version, not from `flags/flags.json`, so flags and values changed since the last deploy are kept.

```bash
# Find and download the latest version
LATEST=$(aws appconfig list-hosted-configuration-versions \
  --application-id $APP_ID \
  --configuration-profile-id $PROFILE_ID \
  --query 'max(Items[].VersionNumber)' --output text)

aws appconfig get-hosted-configuration-version \
  --application-id $APP_ID \
  --configuration-profile-id $PROFILE_ID \
  --version-number "$LATEST" \
  live.json

# Set enabled = true
jq '.values["new-checkout-flow"].enabled = true' live.json > flags-on.json

# Create a new version on top of the latest one and capture its number
VERSION=$(aws appconfig create-hosted-configuration-version \
  --application-id $APP_ID \
  --configuration-profile-id $PROFILE_ID \
  --latest-version-number "$LATEST" \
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
- The AWS SDK v3 comes with the Lambda Node.js 22 runtime, so it is not bundled. `@aws-sdk/client-appconfig` is a dev dependency for types and tests only.
- Status: `npm run build`, `npm test` and `npm run synth` pass. The stacks have not been deployed.
