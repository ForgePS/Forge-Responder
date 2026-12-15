# Deploying with GitHub Actions

`.github/workflows/deploy.yml` deploys everything `firebase.json` describes, in this order: Cloud Functions (in batches, see below), then Firestore rules and indexes and Storage rules, then the website.

| Target | Firebase project | When |
|---|---|---|
| staging | `forge-rms-staging` | Automatically, after CI passes on a push to `main` |
| production | `rms-dashboard-7562e` | By hand: **Actions → Deploy → Run workflow**, branch `main`, target `production` |

A deploy started by hand stops before deploying anything if CI has not passed on that commit. Production deploys only from `main`.

## Why functions deploy in batches

All Cloud Functions ship from one folder, so any change to it makes the Firebase CLI redeploy every function at once, more than 250 of them. That trips three Google limits:

- Cloud Functions: *Per project mutation requests per minute per region*
- Cloud Run: *Write requests per minute per region*
- On staging, Cloud Run's *total CPU per project per region* (20 vCPU)

`scripts/deploy-functions-batched.mjs` deploys 10 functions at a time with a 90-second pause, retries failed batches once, and exits with an error if any still fail. A full run takes about an hour and 40 minutes.

The Firebase CLI always redeploys a function named in `--only`, even if it hasn't changed. And all functions share one source package, so a change anywhere in `functions/` changes every one. So it's all or nothing: the workflow finds the commit of the last successful deploy to that target and passes it as `--since`. If `functions/` is the same as at that commit, the script deploys nothing and the step takes seconds. To force a full redeploy (for example after changing a function secret), run the workflow by hand and tick **Redeploy every Cloud Function**.

The script passes `--force` to each batch. In CI there is nobody to answer the CLI's questions, and without it a new function with `retry: true` fails with "Pass the --force option to deploy functions with a failure policy". Because each batch uses `--only` with names taken from `functions/index.js`, `--force` can't delete any function outside the batch.

The upgrade of `firebase-functions` from 6.x to 7.4.0 changes `functions/package.json` and its lockfile, so the next deploy to each target (staging and production) redeploys all of the functions, a full run of about an hour and 40 minutes. Their names and settings (regions, memory, CPU, timeouts, secrets, triggers, invoker) are unchanged.

If a run by hand stops partway, `--start-at <batch number>` resumes from that batch, and the script prints the exact command for any batch that still failed.

If the limits are raised (in the Cloud console, **IAM & Admin → Quotas**), you can pass a bigger `--batch-size` or a shorter `--pause`.

## Deploying by hand

From an up-to-date `main`, with `npm ci` run in the repo and in `functions/`:

```bash
npm run deploy:functions:batched -- --project staging
npx firebase deploy --only firestore:rules,firestore:indexes,storage --project staging
npx firebase deploy --only hosting --project staging
```

For production, use `--project prod`. `--dry-run` lists the batches without deploying, and `--since <commit>` skips the deploy when `functions/` hasn't changed since that commit.

In Google Cloud Shell:

- Run `unset GOOGLE_CLOUD_QUOTA_PROJECT` and `gcloud config set project <project id>` first. Cloud Shell bills API calls to its active project, which otherwise may not be the one you're deploying to.
- `npm run deploy:staging` deploys every function at once and runs into the limits above; use the batched commands instead.
- Use Node 22 (`nvm install 22 && nvm use 22`).
- If the website upload stops with "An unexpected error has occurred", run the hosting deploy again; files already uploaded are skipped.

## One-time setup

Do this once for each project, staging and production.

### 1. A service account to deploy with

In the Google Cloud console for the project, go to **IAM & Admin → Service accounts** and create one, for example `github-deploy`. Give it these roles:

- Firebase Admin (`roles/firebase.admin`)
- Cloud Functions Admin (`roles/cloudfunctions.admin`)
- Cloud Run Admin (`roles/run.admin`), because second-generation functions run on Cloud Run
- Service Account User (`roles/iam.serviceAccountUser`), so it can deploy functions that run as the runtime service account
- Secret Manager Viewer (`roles/secretmanager.viewer`), because the functions reference secrets such as `ANTHROPIC_API_KEY`
- Cloud Scheduler Admin (`roles/cloudscheduler.admin`), for the scheduled functions
- Artifact Registry Administrator (`roles/artifactregistry.admin`), for the functions' container images

If a deploy fails with a permission error, the error names the permission that's missing; add the role that grants it.

### 2. GitHub environments

In the repository's **Settings → Environments**, create `staging` and `production`. Give each one credentials for its own project, so the staging credentials can never deploy to production. Use one of these:

- **Service account key (simplest).** Create a JSON key for the service account (**Keys → Add key → JSON**). Store the whole file as the environment secret `FIREBASE_SERVICE_ACCOUNT`, then delete the downloaded copy.
- **Workload Identity Federation (no stored key).** Set the environment variables `GCP_WORKLOAD_IDENTITY_PROVIDER` (for example `projects/123456789/locations/global/workloadIdentityPools/github/providers/github`) and `GCP_SERVICE_ACCOUNT` (the service account's email). When these are set, the workflow uses them instead of a key. Google's guide: https://github.com/google-github-actions/auth#workload-identity-federation-through-a-service-account

On `production`, add **Required reviewers**. Every production deploy then waits for one of them to approve it.

## Things the workflow does not do

- **Deleting a Cloud Function.** If a function was removed from the code, the deploy stops rather than deleting it. Delete it yourself (`firebase functions:delete <name> --project <alias>`), then run the deploy again.
- **Secrets.** Set function secrets yourself with `firebase functions:secrets:set <NAME> --project <alias>`.
- **Settings outside Firebase deploy.** This covers turning on APIs (for example Speech-to-Text), granting the functions' own service account its roles, and webhook URLs at Twilio. `docs/parity/README.md` lists those needed by the parity modules.
