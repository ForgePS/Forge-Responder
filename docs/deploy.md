# Deploying with GitHub Actions

`.github/workflows/deploy.yml` deploys everything `firebase.json` describes: the website, Cloud Functions, Firestore rules and indexes, and Storage rules.

| Target | Firebase project | When |
|---|---|---|
| staging | `forge-rms-staging` | Automatically, after CI passes on a push to `main` |
| production | `rms-dashboard-7562e` | By hand: **Actions → Deploy → Run workflow**, branch `main`, target `production` |

A deploy started by hand stops before deploying anything if CI has not passed on that commit. Production deploys only from `main`.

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
