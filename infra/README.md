# Deploying AcademiaPath to Google Cloud

The demo runs on Cloud Run in project `elearning-514315` (region `us-central1`). Every merge to `main` builds and deploys it through GitHub Actions.

| Service | URL |
| --- | --- |
| Web | https://academiapath-web-871079669510.us-central1.run.app |
| API health | https://academiapath-api-871079669510.us-central1.run.app/api/v1/health |
| API readiness (database and build) | https://academiapath-api-871079669510.us-central1.run.app/api/v1/ready |

The same GCP project will also host the migrated ITIL eLearning platform. Everything that belongs to AcademiaPath uses the `academiapath` prefix and the label `app=academiapath`; ITIL uses `itil-`. Filter Billing reports by that label to see each platform's cost.

## What is deployed

| Resource | Name | Notes |
| --- | --- | --- |
| Cloud Run service (API) | `academiapath-api` | Fastify, Dockerfile target `api`, runs as `academiapath-runtime` |
| Cloud Run service (web) | `academiapath-web` | Next.js, Dockerfile target `web`, port 3000; proxies `/api/*` to the API |
| Cloud Run job | `academiapath-migrate` | Drizzle migrations, Dockerfile target `migrate`; runs before every API deploy |
| Cloud SQL | `academiapath-db` | PostgreSQL 16, `db-f1-micro`, database `academiapath`, user `academiapath_app`; billed while it exists |
| Secret Manager | `academiapath-db-url` | `DATABASE_URL` over the Cloud SQL socket |
| Cloud Storage | `elearning-514315-academiapath-files` | Private; mounted in the API at `/mnt/documents` for uploaded documents |
| Artifact Registry | `academiapath` | Docker images `api`, `migrate`, `web`, tagged with the commit SHA |
| Service account | `academiapath-runtime` | Used by the running services: Cloud SQL client, Vertex AI user, secret accessor, object admin on its bucket |
| Service account | `academiapath-deployer` | Used by GitHub Actions: Cloud Run admin, Artifact Registry writer, can act as `academiapath-runtime` |
| Cloud Run job (prepared, not created yet) | `academiapath-seed-demo` | One-off demo seed, run by hand only; reuses the release's `migrate` image and `academiapath-runtime`. See "Demo users and courses" below |
| Secret Manager (prepared, not created yet) | `academiapath-demo-credentials` | The five demo role accounts' passwords, created by `infra/demo-credentials.sh`; readable only by `academiapath-runtime` and the people granted access |

Environment variables for each service, and where each value comes from, are listed in [`cloud-run.env.example`](cloud-run.env.example).

## How a deployment works

`.github/workflows/deploy.yml` runs on every push to `main`, or manually from **Actions → Deploy to Cloud Run (demo) → Run workflow**.

1. It authenticates with the `GCP_SA_KEY` repository secret, the JSON key of `academiapath-deployer`.
2. It builds the `api`, `migrate` and `web` images and pushes them to Artifact Registry. `API_ORIGIN` is passed at build time because Next.js fixes its rewrites when it builds.
3. It runs the `academiapath-migrate` job and waits for it. A failed migration stops the deployment before the API changes. The previous version keeps serving on the migrated database, which is safe because migrations only add (see "Rules for changing the deployment").
4. It deploys `academiapath-api` as a new revision **without traffic**, tagged `candidate`, and tests it at its own URL (`https://candidate---academiapath-api-….run.app`): `/api/v1/health`, and `/api/v1/ready`, which must answer 200 and report the commit being deployed as `buildSha`. Then the same for `academiapath-web`: `/login`, and `/api/v1/ready` through the web app.
5. It sends all traffic to the new API, tests the new web revision (still without traffic) against it, and sends all traffic to the new web revision.
6. It smoke-tests the public addresses. The revisions that were replaced keep the tag `previous`, for a rollback.

A full run takes about 5 minutes, plus the tests of step 4 and 5. The first one succeeded on November 10, 2026 (commit `98996d1`). The traffic steps are in [`cloud-run-release.sh`](cloud-run-release.sh) (AP-OPS-10). They use the deployer's existing roles, and revisions without traffic cost nothing while idle (`--min-instances=0`).

The web image has the API's public address built in, so the new web app can reach the new API only once the API has switched. For those seconds people use the previous web app with the new API, as in every deployment before.

### If a deploy fails

The site keeps working: people stay on the previous version, or are sent back to it. The run is red, and its last step, **Keep the previous revisions serving**, says which revisions serve.

| It failed in | What happened to traffic |
| --- | --- |
| Migrations, **Deploy API**, **Deploy web**, or a test marked "no traffic yet" | Nothing moved |
| **Test the new web revision with the new API** | The API was switched back; the web app never moved |
| **Smoke test**, or a run cancelled half-way | Every service that had switched was switched back |

1. Read the red step. A new revision that failed its tests can still be opened at its `candidate` URL and has its own logs in Cloud Run.
2. Fix it and merge, or re-run the workflow if the cause was temporary. Migrations that already ran stay, and are not run twice.
3. If the last step says a service could **NOT** be switched back, run the command it prints.

### Roll back

For a deployment that passed but turns out to be bad. It needs Sagar's authorization, like any deployment.

1. **Actions → Roll back (manual) → Run workflow**, on `main` ([`rollback.yml`](../.github/workflows/rollback.yml)). In a minute or two, both services return to the revisions that served before the last successful deployment. It builds nothing and runs no migration; it tests those revisions first, and waits for a deployment in progress. Running it again changes nothing: it goes back one version only.
2. **Revert or fix the faulty commit before the next merge:** the rollback does not change the code, and every push to `main` deploys `main`.

The `previous` revisions exist from the first deployment made with this workflow. Without GitHub Actions, the same change by hand is (`gcloud run revisions list --service=academiapath-api --region=us-central1` shows the names):

```bash
gcloud run services update-traffic academiapath-web --region=us-central1 --to-revisions=PREVIOUS_WEB_REVISION=100 --remove-tags=candidate
```

```bash
gcloud run services update-traffic academiapath-api --region=us-central1 --to-revisions=PREVIOUS_API_REVISION=100 --remove-tags=candidate
```

## Custom domains (AP-OPS-09)

The API accepts browser requests only from the web service's own run.app URLs and from the domains listed here. On any
other domain the site loads, but sign-in fails.

1. Map the domain to `academiapath-web` and wait until its certificate is active.
2. Set the repository **variable** `PUBLIC_WEB_ORIGINS` (not a secret): `https://` and the domain name only, at most 5
   separated by commas. The first one is the address in email links. A value with a path, a final slash, a port or a
   wildcard fails the deployment before anything changes.
   ```bash
   gh variable set PUBLIC_WEB_ORIGINS --repo Peer-Consulting-Resources-Inc/AcademiaPath --body "https://lms.example.edu"
   ```
3. Register the domain's redirect URIs, next to the run.app ones (Administration › Integrations lists the exact ones):
   - Microsoft (Entra app registration › Authentication › Web): `https://lms.example.edu/api/v1/integrations/microsoft-teams/callback`
   - Google (OAuth client › Authorized redirect URIs): `https://lms.example.edu/api/v1/integrations/google-meet/callback`
4. Deploy (the next merge, or **Run workflow**), then sign in on the domain.

People sign in on each address separately. Behind an external Application Load Balancer, `CLIENT_IP_PROXY_HOPS` changes
too (see "Client addresses (AP-SEC-06)").

## One-time setup (already done)

Keep these steps for a new environment, such as a university's own project.

1. Enable the APIs: Cloud Run, Cloud SQL Admin, Cloud Storage, Vertex AI, Secret Manager, Artifact Registry and IAM.
2. Create the Artifact Registry repository `academiapath` and the two service accounts with the roles in the table above.
3. In Cloud Shell, run `bash infra/setup-demo.sh`. It creates Cloud SQL, the database and user, the `academiapath-db-url` secret and the documents bucket. It is safe to re-run, and it never prints the database password.
4. Create a JSON key for `academiapath-deployer` and save its full content as the GitHub repository secret `GCP_SA_KEY`. Delete the local key file afterwards.

## Firebase Authentication (Identity Platform)

Firebase is attached to the same project (`elearning-514315`), and Authentication is upgraded to **Identity Platform**. The application does not use it yet: sign-in still runs on the API's own password and session tables until the integration described in the functional spec (Authentication section) is built.

### Configured in the Firebase console

| Setting | Value |
| --- | --- |
| Sign-in providers | Email/Password and Google enabled. Microsoft and the university's SAML or OIDC SSO come later. |
| Public-facing name | `AcademiaPath`. Shown on the Google sign-in screen and used as `%APP_NAME%` in emails. |
| Support email | `claudio.obregon@peer-consulting.com`. Change it later in Project settings → General; the list only offers project members or Google Groups you manage. |
| User account linking | Link accounts that use the same email, so one person stays one user across providers. |
| Authorized domains | `localhost`, plus `academiapath-web-871079669510.us-central1.run.app` (check it is listed; Firebase sign-in fails on any domain that is not). |
| Email sender name | `AcademiaPath`, from `noreply@elearning-514315.firebaseapp.com` |

### Email templates and language

The platform is bilingual, and Firebase handles this with **one template per email type**. Firebase ships its own translated version of each template.

- **Template language (Spanish):** in Authentication → Templates, the template language is set to **Spanish**. That only sets the default language; it does not replace the English template.
- **Per-user language:** when the web app requests a verification or password-reset email, it must set the user's language first, with `auth.languageCode = 'es'` or `auth.languageCode = 'en'`, from the user's language preference in AcademiaPath. Firebase then sends that language's version.
- **No language set:** Firebase uses the default, Spanish.
- **Keep subject and body unmodified.** Firebase only translates its default text. A subject typed by hand is sent as-is to every user, whatever their language. The body of the email verification template cannot be edited at all, to prevent spam.
- **Full control:** for custom content or design, generate the action links in the API with the Firebase Admin SDK (`generateEmailVerificationLink`, `generatePasswordResetLink`) and send the emails through a transactional email service. SMTP settings in the console only change the sending server, not the text.

### Still to do for the integration

- Grant the API's runtime account the Firebase Auth admin role. It needs no key; the Admin SDK uses Application Default Credentials:
  ```bash
  gcloud projects add-iam-policy-binding elearning-514315 \
    --member=serviceAccount:academiapath-runtime@elearning-514315.iam.gserviceaccount.com \
    --role=roles/firebaseauth.admin
  ```
- Register the web app in Project settings → Your apps → Web (`academiapath-web`), and copy its config into the `NEXT_PUBLIC_FIREBASE_*` variables listed in `cloud-run.env.example`. These values are public by design, not secrets.
- Do not create keys for the `firebase-adminsdk-…` service account that Firebase created.

## Demo users and courses (seed job)

The demo database starts empty. The one-off Cloud Run job `academiapath-seed-demo` creates the synthetic accounts and the demo courses through the API's own code (authentication, authorization, review, grading and audit), the same dataset as `pnpm db:seed:demo` locally plus the AP-025 announcements and calendar. **No deployment and no start-up runs it.** Someone runs it on purpose, from **Actions → Seed demo data (manual)** ([`seed-demo.yml`](../.github/workflows/seed-demo.yml)) or with the `gcloud` commands below. Code: `apps/api/scripts/seed-cloud-demo.ts` and `apps/api/scripts/demo/cloud.ts`.

| Mode | What it does |
| --- | --- |
| `check` (default) | Read-only. Verifies the environment, that every migration is applied, that the database holds only synthetic demo data, that document storage is writable and every stored document is present, and that the credentials are valid. |
| `create` | Creates what is missing. An existing account keeps its password. Re-running creates nothing. Ends by signing each role account in once with its credential. |
| `reset-credentials` | Replaces the five role accounts' passwords with the latest secret version and ends their open sessions. Changes nothing else. |

### Safety rules

- **Approved environment only.** It runs only as the Cloud Run job `academiapath-seed-demo` in `elearning-514315`, with:
  - `NODE_ENV=production`;
  - the `academiapath` database on `academiapath-db`;
  - the documents bucket mounted at `/mnt/documents`; otherwise the uploaded demo documents would be lost with the container.

  It refuses to run inside a Cloud Run service. A `local` target exists for testing against a database on the developer's machine only.
- **Typed confirmations.**
  - `create` needs `DEMO_SEED_CONFIRM=academiapath-demo`.
  - `reset-credentials` also needs `DEMO_SEED_CONFIRM_RESET=reset-demo-credentials`.
  - The job definition defaults to `check`.
- **Stops before changing anything** if the database holds:
  - accounts outside the synthetic set;
  - demo accounts with another system role;
  - academic records that are not demo fixtures;
  - document rows whose file is missing.

  A credential reset checks the accounts only.
- **One run at a time:** a PostgreSQL advisory lock, and the job has no retries.
- **No secrets in output.** It prints no password, hash, session token or database URL. Every run and account change is audited:
  - `system.demo_seed` and `auth.seed_session`;
  - `user.created`, `user.password_set` and `user.password_reset`.

  The job's sessions are revoked when it ends.
- **Development seeds stay local.** `db:seed:dev` and `db:seed:demo` still refuse production, Cloud Run and Cloud SQL.

### Demo accounts

| Display name | Email | Role |
| --- | --- | --- |
| Demo Administrator | `admin@academiapath.example` | Administrator (system role) |
| Demo Reviewer | `reviewer@academiapath.example` | Design team in all four courses |
| Demo Instructor | `instructor@academiapath.example` | Instructor in all four courses (including the draft evening group) |
| Demo Teaching Assistant | `ta@academiapath.example` | Non-editing instructor in ITIL 4 Foundation and Project Management; student in Introduction to AI |
| Demo Student | `student@academiapath.example` | Student in all four courses (the draft course stays hidden until published) |

`learner.a@` and `learner.b@academiapath.example` are supporting learners. They have no password and cannot sign in; they only fill gradebooks.

### Credentials

- **Where they live.** Each role account gets its own random 24-character password in the Secret Manager secret `academiapath-demo-credentials`.
  - [`demo-credentials.sh`](demo-credentials.sh) creates the secret and prints nothing.
  - The job reads it as `academiapath-runtime`. GitHub never sees it.
- **Who may read it.** Grant access per person (Sagar decides who):
  ```bash
  gcloud secrets add-iam-policy-binding academiapath-demo-credentials --project=elearning-514315 \
    --member=user:EMAIL --role=roles/secretmanager.secretAccessor
  ```
- **How to retrieve them.** Into a file only you can read:
  ```bash
  (umask 077; gcloud secrets versions access latest --secret=academiapath-demo-credentials \
    --project=elearning-514315 > ~/academiapath-demo-credentials.json)
  ```
  Delete the file after the demo. Never paste the passwords into chat, e-mail, tickets or GitHub.
- **Rotation.** Run `demo-credentials.sh` again, which adds a version, then run the seed in mode `reset-credentials`. Do this after the demo.

### Release sequence (one coordinated rollout)

1. **Approvals (Sagar).** Approve:
   - the deployment;
   - the new secret;
   - the IAM bindings;
   - creating the seed job.
2. **Merge the preparation PR into `feat/ap-025-announcements-calendar`.** This deploys nothing: only pushes to `main` deploy.
3. **Merge PR #26 into `main`.** This triggers **Deploy to Cloud Run (demo)**, about 5 minutes:
   - it builds the images from the merge commit;
   - the `academiapath-migrate` job applies migrations 0026 and 0027 (28 in total);
   - it deploys the API and the web app and smoke-tests them.

   Continue only when the run is green.
4. **Create the credentials secret** in Cloud Shell: `bash infra/demo-credentials.sh`. Then grant read access to Sagar and Claudio. This step may also come before step 3.
5. **Actions → Seed demo data (manual), mode `check`.** The first run also creates the job definition. Expect `Ready. Nothing was changed.` in Cloud Logging (Cloud Run job `academiapath-seed-demo`).
6. **Same workflow, mode `create`, confirm `academiapath-demo`.** Expect:
   - the accounts table;
   - the record counts;
   - `Sign-in check: 5/5`.

   Optionally run `create` again: every count shows 0 created.
7. **Retrieve the credentials and check the web app**, signing in as each account:
   - **Admin:** the overview shows 2 programs and 4 courses; **Announcements & calendar** shows *Cierre del semestre 2026-2*.
   - **Instructor:** **Teaching** lists the courses; the ITIL gradebook opens; the course calendar shows the review session.
   - **Teaching assistant:** **Read & grade**; no publishing controls in announcements.
   - **Reviewer:** **Content review** counts.
   - **Student:** three courses; unread announcements; the calendar; released grades in Project Management. Open the document *Service value chain overview* and download it, which proves the bucket holds the files.

**Rollback.** The migrations only add tables, so the previous revision runs on the new schema: see "Roll back" above.
The demo data can stay. Never reset or delete the database.

**Without GitHub Actions.** In Cloud Shell, run the two commands of `seed-demo.yml` (`gcloud run jobs deploy …` with the deployed `migrate` image, then `gcloud run jobs execute academiapath-seed-demo --update-env-vars=DEMO_SEED_MODE=…,DEMO_SEED_CONFIRM=… --wait`).

### Cost

- **Cloud Run job:** billed only while it runs. It uses 1 vCPU and 1 GiB for about 1–2 minutes per run, which is within the Cloud Run free tier, or otherwise a fraction of a cent per run.
- **Secret Manager:** one secret. It is free within the monthly allowance (a few active versions); beyond it, about USD 0.06 per active version per month.
- **Cloud SQL and Cloud Storage:** a few hundred rows and three small documents, on the existing instance and bucket.
- **Nothing else new:** no new image (the job reuses the release's `migrate` image), no new instance, and no Vertex AI or other paid API call.

## Account activation links

`deploy.yml` sets `ACCOUNT_INVITATION_DELIVERY=administrator_handoff` on the API (AP-DEMO-02). New accounts have no
password. To activate one (for example a tester's account):

1. An administrator creates the account under **Administration → Users → New user**, with its system role and course
   roles. No link is created or sent.
2. The administrator verifies the person's identity, opens the account's page, ticks **I verified this person's
   identity and will give them the link privately**, and creates the activation link.
3. The link is shown once, works once and expires after 24 hours at most. Give it to the person in person or through a
   private channel; never post it in shared chats, tickets, documents or GitHub. The person chooses their own password.

Links are never issued for accounts that already have a password (`ACCOUNT_ALREADY_ACTIVATED`): they are not password
resets, so the demo accounts are unaffected. Each link is audited (`user.invitation_issued`, with the administrator and
`identityConfirmed`); the token is never stored or logged. Only administrators can issue links. Do not issue links for
the supporting learners `learner.a@` and `learner.b@`, which have no password by design.

**Many students at once (AP-ENROLL-02).** Under **Administration → Users → Bulk enroll (CSV)**, an administrator can
upload a CSV (`email;given_name;family_name;preferred_language;institutional_id`, comma or semicolon, at most 500
rows) that creates the missing student accounts and enrolls everyone in one course, all or nothing. In
`administrator_handoff` mode the administrator must tick the same identity confirmation; the new accounts' links are
then offered **once**, as a CSV download, and are never shown or returned again. That file works like a set of
passwords: hand each link over privately and delete the file. With `disabled`, accounts are created without links.

**Activation limits.** Opening a link (`/auth/activation/preview`) and activating (`/auth/activate`) are each limited
to **10 attempts per link** and **200 attempts per client address** in 15 minutes, counted in the shared PostgreSQL
store across instances, so a whole classroom behind one NAT can activate together. Above either limit the API answers
`429 RATE_LIMITED`. A wrong, used, expired or revoked link always gets the same answer.

### Accounts other than the demo data and the seed job

The seed job (`academiapath-seed-demo`, workflow **Seed demo data (manual)**) never runs on its own: deployments
(`deploy.yml`) only build, migrate and deploy. It only works on a database that holds nothing but demo data. Once any
other account exists (a tester's account included, active or deactivated), every mode, `check`, `create` and
`reset-credentials`, stops with "N account(s) are not synthetic demo accounts" and changes nothing
(`apps/api/test/demo/seed-cloud-demo.test.ts`). It never names, modifies or overwrites such an account: it only ever
writes to its seven fixed demo addresses. Deployments, migrations and sign-in with the demo accounts are not affected.

Procedure for a dedicated account (each step with Sagar's authorization):

1. After the deployment of `main` has succeeded, run **Seed demo data (manual)** with mode `check`. It must end with
   "Ready. Nothing was changed." If it reports missing demo accounts or data, run mode `create` now.
2. Run any other seed you still need now, including `reset-credentials` if the demo passwords must change before the
   account exists.
3. Only then create the account (steps above).
4. From then on the seed job refuses every mode until that account is removed. Rotating the demo credentials after
   the demo then needs either a reviewed change to the seed job or an authorized removal of that account (a production
   data change).

**Switching it off.** Remove `@ACCOUNT_INVITATION_DELIVERY=administrator_handoff` from the API `--set-env-vars` in
`deploy.yml` (production then uses the code default, `disabled`) and merge. That deploys, so it needs Sagar's
authorization. The workflow replaces every API variable on each deployment, so a change made only with
`gcloud run services update` is undone by the next merge. With `disabled`, no new links can be issued, but a link that
was already issued keeps working until it is used or expires (at most 24 hours). To cancel one at once, deactivate that
pending account on its page (this revokes its open links; after reactivation a new link is needed).

## Client addresses (AP-SEC-06)

Browsers reach the API only through the web app (`/api/*`), so the API's own view of the caller is the web app.
Sign-in and activation limits, audit records and API request logs use the browser's real address instead, like this:

- When a request reaches the web service's run.app URL, Google's front end appends the browser's address to
  `X-Forwarded-For`. For every small `/api/*` request of known length (see "Only small requests" below), the web app
  (`apps/web/src/proxy.ts`) takes the entry `CLIENT_IP_PROXY_HOPS` places from the right (`1`, the right-most entry)
  and sends it to the API as `X-AP-Client-IP`, with `X-AP-Proxy-Token` (`API_PROXY_TOKEN`). It removes those two
  headers when a browser sends them. Entries further left are written by the client and never used.
- The API uses `X-AP-Client-IP` only when `X-AP-Proxy-Token` matches its own `API_PROXY_TOKEN` (at least 32 bytes,
  compared in constant time) and the value is a plain IPv4/IPv6 address. Otherwise it ignores both headers and uses
  the address that connected to it. `TRUST_PROXY` stays unset: the API never reads `X-Forwarded-For` itself.
- Requests sent straight to the API's run.app URL (no legitimate traffic goes there) all share one address, so they
  share one sign-in limit per email. Restricting the API's ingress to the web service is the longer-term fix; it needs
  networking and cost approval.

| `API_PROXY_TOKEN` GitHub secret | Behaviour |
| --- | --- |
| Missing or empty | Neither service gets the variable. Every proxied request is counted under the web app's address, as before AP-SEC-06: activation limits are shared by everyone, a sign-in lockout applies to every client using that email, and audit records hold the web app's address. |
| Set (64+ hex characters) | Per-client sign-in and activation limits, and per-client audit records and API request logs, except for requests the proxy step skips (uploads, bodies of 1 MB or more, chunked bodies), which keep the shared address. |
| Set but not hexadecimal, or shorter than 64 characters | The deployment stops at "Check the optional API proxy token", before anything is deployed. The value is never printed. |

**Create the secret** (once). The value goes straight from `openssl` to GitHub, never to the screen, a file or a chat:

```bash
openssl rand -hex 32 | gh secret set API_PROXY_TOKEN --repo Peer-Consulting-Resources-Inc/AcademiaPath
```

Then redeploy: run the "Deploy to Cloud Run (demo)" workflow, or wait for the next merge to `main`. There is no Secret
Manager entry. `deploy.yml` passes the token to both services as a plain environment variable, so anyone who can view
the services' configuration in the project can read it.

**Rotate it:** run the same command with a new value, then redeploy. The API is deployed before the web app, so for
about a minute the web app still sends the old token. During that minute forwarded addresses are ignored (as if no
token were set) and nothing fails. **Turn it off:** run `gh secret delete API_PROXY_TOKEN --repo
Peer-Consulting-Resources-Inc/AcademiaPath` and redeploy.

**Load balancer:** if an external Application Load Balancer is put in front of the web service, set
`CLIENT_IP_PROXY_HOPS=2` for the web service in `deploy.yml`. The load balancer appends the client's address and then
its own. Any value other than 1–9 stops the web app at start.

**Startup lines** (Cloud Logging; never the token itself):
- API: `Client addresses: addresses forwarded by the web proxy are used`.
- Web: `Client addresses: forwarded to the API (API_PROXY_TOKEN is set; CLIENT_IP_PROXY_HOPS=1)`.

**Only small requests of known length go through the proxy step.** For every request that `src/proxy.ts` runs for,
Next.js holds the whole request body in memory before forwarding it to the API, and nothing requires a session first.
The proxy is therefore skipped for:
- multipart requests (uploads);
- a `Content-Length` of 1,000,000 bytes or more;
- any `Transfer-Encoding` (a chunked body declares no length).

So **the most it can hold is just under 1 MB per request**. Skipped requests behave exactly as on `main`:
- They stream to the API, and an unauthorized or oversized one is refused before it is sent. Measured with
  unauthenticated 26 MiB bodies: an upload got `401`, and a JSON body was refused in 3–26 ms, both after 1 MiB had been
  sent. On the earlier proxy-for-everything version, both were answered only after all 26 MiB.
- Their audit records keep the web app's shared address.
- `X-AP-*` headers a browser adds to them reach the API, which ignores them without the token.

That includes **course-import previews and imports of 1 MB or more** (up to 20 MiB; small ones still forward the
address). An oversized body can reach the browser as the API's `413` or as the web proxy's own `500`/`400`: Fastify
closes the connection after a `413`, which races with the proxy still sending. That is the same on `main` (30 runs
each: 22 × `413`, 6 × `500`, 2 × `400`).

`experimental.proxyClientMaxBodySize` stays at 27 MiB. It caps every forwarded body, uploads included, and a lower
value cuts uploads off (they then fail with `500`; measured at 22,085,632 bytes). A streaming route handler instead of
the rewrite and `src/proxy.ts` would remove even the 1 MB per request; that is an optional follow-up.

### Verifying it in production (after a deployment with the secret set)

Use a made-up address such as `ratelimit-check@example.invalid`, so that no real account is locked. Production allows 5
attempts per address and email in 15 minutes (`LOGIN_RATE_LIMIT_MAX`). The counters expire on their own.

1. On Cloud Logging, check both startup lines above.
2. **(a) Spoofing must not create buckets.** From one machine, send 6 wrong sign-ins, each with a different fake
   `X-Forwarded-For`:

   ```bash
   WEB=https://academiapath-web-871079669510.us-central1.run.app
   for i in 1 2 3 4 5 6; do
     curl -s -o /dev/null -w "%{http_code}\n" -X POST "$WEB/api/v1/auth/login" \
       -H "Origin: $WEB" -H 'Content-Type: application/json' -H "X-Forwarded-For: 198.51.100.$i" \
       --data '{"email":"ratelimit-check@example.invalid","password":"wrong-password"}'
   done
   ```

   Expected: `401` five times, then `429`. If the sixth is `401`, a fake `X-Forwarded-For` creates new buckets. Turn
   the feature off (delete the secret and redeploy) and investigate.
3. **(b) Real clients have their own buckets.** Right after (a), from a different network (for example a phone
   hotspot), send one wrong sign-in for the same email:

   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" -X POST "$WEB/api/v1/auth/login" \
     -H "Origin: $WEB" -H 'Content-Type: application/json' \
     --data '{"email":"ratelimit-check@example.invalid","password":"wrong-password"}'
   ```

   Expected: `401`, not `429`. If it is `429`, addresses are not forwarded: check both startup lines, and check that
   both services were deployed with the same token.

## Google Meet automation (AP-MEET-02)

AcademiaPath can create a Google Meet for a live online teaching session with **one organizer Google account** (the
IT training account, a Google account that can record), and later add that meeting's recordings to the session. It is
**completely inert until configured**: without the three secrets below, the API gets none of them, Administration ›
Integrations › Google Meet says "Not configured", the session form's "Create Google Meet automatically" is disabled
with "Not configured on this server", and nothing calls Google. Manual join links work exactly as before.

How it works:
- **Connect (administrators):** Administration › Integrations › Google Meet › "Connect Google account" runs the OAuth 2.0
  authorization-code flow for web server applications with PKCE (S256), `access_type=offline` and `prompt=consent`.
  The `state` is bound to the administrator's sign-in session, single use, valid 10 minutes. Scopes: `openid`, `email`,
  `https://www.googleapis.com/auth/meetings.space.created` and `https://www.googleapis.com/auth/meetings.space.settings`.
  **No Drive scope.** The refresh token is stored encrypted (AES-256-GCM, key derived from `MEET_TOKEN_KEY`); no token
  is ever returned, logged or audited. Connecting and disconnecting are audited with the account email.
- **Create meetings:** an instructor ticks "Create Google Meet automatically" on a live online session. The session is
  saved first, then the API creates a Meet space (`spaces.create`) with the access type below and automatic recording
  (`artifactConfig.recordingConfig.autoRecordingGeneration = ON`, needs the settings scope; an administrator can switch
  "Record automatically" off on the same card, and "Apply to upcoming classes"), and makes its meeting URI
  the session's classroom link. If Google fails, the session is kept and the instructor sees why.
- **Import recordings (no scheduler):** after a Meet-backed session ends, opening the session or the course's Class
  recordings page (staff or student) checks Google, at most once every 10 minutes per session, for 14 days after the
  end. Each recording whose file is generated (`FILE_GENERATED`) is added once as "Recording – YYYY-MM-DD HH:MM", with
  the Drive link Google returns, and the students of a published session see it and are notified; with
  Integrations › Class recordings on "After staff publish", staff publish each one first. Staff also have "Check for
  recordings now" in the session's recordings panel.
- **Not done:** Drive sharing, attendance, transcripts, Calendar invitations, per-instructor accounts.
- **Students and recordings:** recordings stay in the organizer account's Google Drive. AcademiaPath links to them and
  changes no sharing, so **a student can open a recording only if that account's Drive sharing allows it** (for
  example its "Meet Recordings" folder shared with the university, or each file shared as needed).

Who joins without asking (`MEET_ACCESS_TYPE`, Meet's `SpaceConfig.accessType`; applies to meetings created afterwards):

| Value | Meaning for students outside the organizer account's organization |
| --- | --- |
| `TRUSTED` (default) | Members of the organizer's organization (and dial-in users) join directly. Students from outside it, for example with a personal Gmail account, ask to join ("knock") and the host or a co-host admits them. |
| `OPEN` | Anyone with the link joins without asking. |
| `RESTRICTED` | Only invitees join directly. AcademiaPath sends no invitations, so the host has to admit every student. |

### Setup checklist (technical lead)

Merging to `main` deploys, and deploying needs Sagar's authorization; anything that may add Google Cloud cost also
needs Claudio's approval. AcademiaPath adds no Google Cloud resource for this feature.

1. **Organizer account.** Use the IT training account (a Google Workspace account whose edition includes Meet
   recording). Automatic recording starts only when someone allowed to record (for example that account) joins.
2. **Enable the Google Meet REST API** in project `elearning-514315` (Console: APIs & Services › Library › "Google
   Meet REST API", or `gcloud services enable meet.googleapis.com --project=elearning-514315`).
3. **OAuth consent screen** (Google Auth Platform):
   - Audience: user type **External**, publishing status **In production**, **not Testing**. With Testing, Google's
     refresh tokens expire after 7 days and the page shows "Reconnect needed" every week.
   - Branding: app name "AcademiaPath", a support email.
   - Data access (scopes): `openid`, `.../auth/userinfo.email`, `.../auth/meetings.space.created`,
     `.../auth/meetings.space.settings` and `.../auth/gmail.send` (AP-MAIL-01 notification emails; optional: Meet works
     if it is unticked, and email stays "Not granted"). Nothing else, no Drive scope, nothing that reads mail.
     `meetings.space.created` and `gmail.send` are classified Sensitive by Google, so an unverified app may show an
     "unverified app" warning on the consent page; for the one organizer account this is expected (or submit the app
     for verification). Email is sent only after an administrator turns it on under Administration › Integrations.
4. **OAuth client:** Google Auth Platform › Clients › Create client › type **Web application**, name "AcademiaPath
   web". Authorized redirect URIs: exactly
   `https://academiapath-web-871079669510.us-central1.run.app/api/v1/integrations/google-meet/callback`, plus the same
   path on the default `*.a.run.app` URL if administrators use that one. The Integrations page lists the exact URIs
   (one per allowed web origin). No JavaScript origins are needed.
5. **GitHub secrets** (values never on screen, in a file or in a chat). `gh secret set` asks for the value:
   ```bash
   gh secret set GOOGLE_OAUTH_CLIENT_ID --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
   ```bash
   gh secret set GOOGLE_OAUTH_CLIENT_SECRET --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
   ```bash
   openssl rand -hex 32 | gh secret set MEET_TOKEN_KEY --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
   Optional (not a secret; default `TRUSTED`):
   ```bash
   gh variable set MEET_ACCESS_TYPE --body TRUSTED --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
6. **Redeploy** (with authorization): run the "Deploy to Cloud Run (demo)" workflow. Its step "Check the optional Google
   Meet settings" must say they are set and well formed (both Google secrets or none, and with them `MEET_TOKEN_KEY`; it
   stops the deployment otherwise and never prints a value). `MEET_TOKEN_KEY` without the Google secrets is fine: Microsoft
   Teams uses it too. The API logs `Google Meet automation is configured` at startup.
7. **Connect:** sign in as an administrator › Administration › Integrations › "Connect Google account", sign in at
   Google as the organizer account and allow everything. Back on the page: "Connected", the account email, the time,
   automatic recording "On".
8. **Test with a live session:** as an instructor, create a published live online session starting in about 10
   minutes with "Create Google Meet automatically"; the join button shows the Meet link. Join as the organizer account
   (the recording starts) and as a test student; talk for a minute; end the meeting. When Google has generated the
   file (it can take a while), open the session or the Class recordings page, or press "Check for recordings now":
   "Recording – <date>" appears and students are notified. Open it as the test student: it plays only if the Drive
   sharing allows it (step 9).
9. **Drive sharing:** in the organizer account's Google Drive, share the "Meet Recordings" folder (or the files) the way
   the institution allows, for example view access for the university's domain.

**Turn it off:** delete the two Google secrets (`gh secret delete NAME --repo
Peer-Consulting-Resources-Inc/AcademiaPath`) and redeploy; existing Meet links and imported recordings stay as they are.
Keep `MEET_TOKEN_KEY` while Microsoft Teams is set up. **Disconnect** from the Integrations page
revokes the token at Google and deletes it. **Rotate `MEET_TOKEN_KEY`:** set a new value and redeploy; the stored token
can no longer be read, the page shows "Reconnect needed", and an administrator connects again. Like `API_PROXY_TOKEN`,
these are plain environment variables of the API service, readable by anyone who can view its configuration.

### Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| The page says "Not configured" after a deploy | Not all three secrets reached the API: check the deploy step "Check the optional Google Meet settings" and the API startup line (`Google Meet is not configured: missing …` names what is missing). |
| Google shows "Error 400: redirect_uri_mismatch" | The OAuth client's redirect URI must equal the one on the Integrations page exactly (https, host, path, no trailing slash). |
| Back on the page with "not valid", "took longer than 10 minutes" or "Your session ended" | The attempt was started in another browser session, used twice, or took more than 10 minutes. Start again from the same browser. |
| "The permission to create meetings was not granted" / automatic recording "Off" | A box was unticked on Google's consent page. Connect again and allow every permission. |
| "Reconnect needed" | Google refused the stored token: access was removed in the account's security settings, the consent screen is in **Testing** (7-day tokens), the token went unused for about six months, or `MEET_TOKEN_KEY` changed. Connect again (and set the consent screen to In production). |
| "Google Meet did not answer as expected" when creating a meeting | The Meet REST API is not enabled in the project, or Google failed. The API log line `Google Meet: creating a meeting space failed` gives the HTTP status and Google's error code (never a token). The session is kept; retry or paste a link by hand. |
| No recording appears | Nobody recorded (automatic recording needs someone allowed to record to join); the file is not generated yet; the session ended more than 14 days ago; or nobody opened the session since (checks happen when it is opened, at most every 10 minutes). Use "Check for recordings now". Google keeps conference records for 30 days. |
| Students cannot open a recording | Drive sharing of the organizer account (step 9). |
| Students wait in the lobby | Expected with `TRUSTED` for accounts outside the organization and with `RESTRICTED`; the host admits them, or use `OPEN`. |

## Microsoft Teams (AP-MEET-03)

Administration › Integrations › **Live class platform** chooses what new live classes use: Google Meet (the default,
as before), Microsoft Teams, Zoom or another platform (both: staff paste the meeting link). Teams, like Google Meet,
uses one organizer account connected by an administrator (OAuth 2.0 with PKCE on the Microsoft identity platform; the
administrator signs in on Microsoft's page only). AcademiaPath then creates a Teams meeting through Microsoft Graph for
each live online class, keeps its title and times in step, deletes it when the class is cancelled, and lists its
recordings for course members, who watch them inside the course (AP-MEET-08: the browser loads the video from the host
account's OneDrive with Microsoft's short-lived pre-authenticated link; no video passes through Cloud Run). Existing classes keep the platform they were created with. Without the three settings below Teams shows
"Not set up" and nothing is called. No Google Cloud resource or cost is added.

### Setup checklist (technical lead)

Merging to `main` deploys, and deploying needs Sagar's authorization. Creating the app registration needs an
administrator of the institution's Microsoft 365 tenant.

1. **Organizer account.** A licensed Microsoft 365 account of the institution's tenant that may create Teams meetings
   and record them (meeting recordings are saved in the OneDrive of whoever records).
2. **App registration** (Microsoft Entra admin center › Identity › Applications › App registrations › New
   registration): name "AcademiaPath", supported account types **Accounts in this organizational directory only**
   (single tenant). Note the **Application (client) ID** and the **Directory (tenant) ID** on its Overview page.
3. **Redirect URI** (Authentication › Add a platform › **Web**): exactly
   `https://academiapath-web-871079669510.us-central1.run.app/api/v1/integrations/microsoft-teams/callback`, plus the
   same path on the default `*.a.run.app` URL if administrators use that one. The Integrations page lists the exact URIs.
   Leave the implicit grant (access and ID tokens) unticked.
4. **API permissions** (API permissions › Add a permission › Microsoft Graph › **Delegated**): `openid`, `email`,
   `offline_access`, `User.Read`, `OnlineMeetings.ReadWrite`, `OnlineMeetingRecording.Read.All`, `Files.Read` and
   `Mail.Send` (AP-MAIL-02 notification emails sent as this account; optional: Teams works without it, and it cannot read
   mail). Nothing else, and no application permissions. AcademiaPath does not ask for `profile`: it reads the connected
   account's id and address with `User.Read` when Microsoft's ID token leaves them out (AP-MEET-05). Then **Grant admin
   consent** for the tenant (`OnlineMeetingRecording.Read.All` needs it). To send email from this account, an administrator connects it with
   Mail.Send allowed and, if Google can send too, chooses Microsoft under Integrations › Email notifications › Send from.
5. **Client secret** (Certificates & secrets › New client secret): copy its **Value** once into the GitHub secret below
   (never on screen, in a file or in a chat). Note its expiry date: a new secret must be set before then.
6. **GitHub secrets** (`gh secret set` asks for the value; `MEET_TOKEN_KEY`, shared with Google Meet, must be set too):
   ```bash
   gh secret set MICROSOFT_OAUTH_CLIENT_ID --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
   ```bash
   gh secret set MICROSOFT_OAUTH_CLIENT_SECRET --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
   ```bash
   gh secret set MICROSOFT_TENANT_ID --repo Peer-Consulting-Resources-Inc/AcademiaPath
   ```
7. **Redeploy** (with authorization). The step "Check the optional Microsoft Teams settings" must say they are set and
   well formed (all three or none, and `MEET_TOKEN_KEY`; it never prints a value). The API logs `Microsoft Teams
   automation is configured`.
8. **Connect:** Administration › Integrations › Microsoft Teams › "Connect Microsoft account", sign in as the organizer
   account and accept. Back on the page: "Connected", the account, recordings allowed. Only accounts of the configured
   tenant are accepted.
9. **Choose the platform:** Live class platform › Microsoft Teams › Save (only possible while connected). Test with a
   live online class: its join button opens Teams; after a recorded meeting, anyone opens the class (or staff press
   "Check for recordings now") and the recording appears for course members (after staff publish it, if Integrations ›
   Class recordings says so). If a recording cannot be played, its page tells staff why (students only read that it is
   not available yet), and staff can paste its share link meanwhile:

   | Reason (log: `failed`) | What to do |
   | ---------------------- | ---------- |
   | `account_not_connected` | Connect the Microsoft account that hosted the class again. |
   | `files_not_granted` | "Connect again" on the Microsoft Teams card and accept `Files.Read`, with admin consent (step 4). The card says so too. |
   | `folder_not_found`, `no_match` | Microsoft may still be processing the video, or somebody else recorded the class (the file is then in their OneDrive). |
   | `ambiguous` | Several videos fit the recording's times, or one fits two recordings: delete or move the extra copy. |
   | `download_refused` | The tenant blocks downloads from OneDrive (SharePoint admin center › Policies › Access control). |
   | `recording_gone` | The recording expired or was deleted at Microsoft. |

   **Before 1 April 2027:** Microsoft retires pre-authenticated download links for OneDrive and SharePoint on that date
   ([announcement](https://devblogs.microsoft.com/microsoft365dev/pre-authenticated-tempauth-urls-are-retiring-move-to-microsoft-entra-id-tokens-before-april-1-2027/)).
   The player depends on them, so it needs another way to get the video by then.

10. **Lobby, presenters and recording (AP-MEET-06, AP-REBUILD-01):** on the same card an administrator chooses who skips
    the lobby (everyone by default), who can present (the organizer by default) and "Record automatically" (on by
    default; the license and the tenant's recording policy must allow it) in new Teams meetings; "Apply to upcoming classes" gives the
    settings to the meetings of classes that have not started. "Check connection" confirms before a class that Microsoft
    still accepts the connection. Two things to know:
    - The organizer is the Microsoft account that created the meeting. With "Organizer only", a teacher who joins a class
      of the shared account with another account cannot share a screen: choose "Everyone", or let teachers connect their
      own account (AP-MEET-04).
    - The tenant's Teams policies come first (Teams admin center › Meetings › Meeting policies): people outside the
      organization join only if anonymous users may join, and can still wait until someone of the organization is in the
      meeting unless anonymous users may start one. Test with a guest before relying on it.

**Turn it off:** choose another platform, disconnect, then delete the three secrets and redeploy; existing Teams links
and imported recordings stay. **Disconnect** deletes the tokens here; to revoke access at Microsoft as well, remove the
app's consent in Entra (Enterprise applications › AcademiaPath › Permissions) or in the account's My Apps page.

## Teachers' own meeting accounts (AP-MEET-04)

One Google or Microsoft account can host only one meeting at a time. Whoever schedules classes can connect their own
under profile menu › **My meeting account**, for the platform chosen above; their new classes are then created on it,
and the shared organizer account keeps hosting everybody else's. Same callback URLs, permissions and secrets: nothing
to set up. Before teachers use it, know that:

- **Microsoft:** only accounts of the configured tenant, each with a license that includes Teams meetings. The tenant's
  admin consent (step 4 of Microsoft Teams) covers them; without it, Microsoft asks each teacher for an administrator's approval.
- **Google:** while the OAuth app is not verified, teachers see the "unverified app" warning and Google limits how many
  accounts may connect. Recordings are in the teacher's own Drive, so its sharing decides who can open them.
- Email is never sent from a teacher's account. Administration › Integrations lists the connected accounts, with Revoke.

## Rules for changing the deployment

- **No secrets in Git:** they go to Secret Manager and are mounted with `--set-secrets`.
- **New environment variables:** add them to `deploy.yml` and document them in `cloud-run.env.example`. The local `.env.example` covers development only.
- **Runtime identity:** the services run as `academiapath-runtime`, never as the default Compute service account, which has Editor on the whole project.
- **Migrations:** schema changes go through Drizzle migrations. The workflow applies them automatically before the API deploy, while the previous version serves, and a rollback does not undo them. So a migration only adds (tables, columns with a default, indexes); it never removes or renames what the previous version uses.
- **Changes by hand:** traffic goes to a named revision, so a revision made with `gcloud run services update` gets no traffic, and the next deployment replaces it. Change `deploy.yml` instead.
- **Merges deploy:** merging to `main` deploys, so keep `main` green and review infrastructure changes first.

## Known limitations

- **No demo users until the seed job runs.** The database is empty until someone runs `academiapath-seed-demo` (see "Demo users and courses" above). `db:seed:dev` and `db:seed:demo` refuse production, Cloud Run and Cloud SQL.
- **Activation links need a person.** New accounts stay pending until an administrator hands over an activation link (see "Account activation links" above). There is no e-mail delivery, self-registration or password reset.
- **Client IPs.** Without the `API_PROXY_TOKEN` secret, the API counts every proxied request under the web app's address. Activation limits per client address (200 in 15 minutes) are then shared by everyone, a sign-in lockout applies to every client using that email, and audit records hold no client address. With the secret, all of these are per client (see "Client addresses (AP-SEC-06)" above). Requests sent straight to the API's URL always share one address. A per-email limit across all addresses, against password guessing from many addresses, does not exist yet.
- **Public services.** Both services allow unauthenticated access, which a public demo needs. The API still enforces its own Origin, CSRF and session checks.
- **JSON key.** `GCP_SA_KEY` is a long-lived credential. Replace it with Workload Identity Federation when possible.

## Next steps

- [ ] Seed job for demo users and courses (needed for the November 20 demo): prepared; run it after the AP-025 release (see "Release sequence")
- [ ] Remove the project-wide `roles/storage.objectAdmin` from `academiapath-runtime`; it keeps access to its own bucket
- [ ] AP-040B: after deploying, confirm `GET /api/v1/system/storage` (administrator) shows `ready` / `mounted`, then set `DOCUMENT_STORAGE_MOUNT_CHECK=enforce` on the API in `deploy.yml` (see `docs/storage-integrity.md`)
- [ ] Firebase Authentication on Identity Platform: console setup done; integration pending (see "Firebase Authentication" above and the functional spec)
- [ ] Vertex AI for the tutor and document summaries (the API uses a local mock today)
- [ ] Workload Identity Federation instead of the JSON key
- [ ] AP-MEET-02: configure Google Meet automation (see "Google Meet automation (AP-MEET-02)" › "Setup checklist")
- [ ] Load balancer, custom domain and Cloud Armor before production (then `CLIENT_IP_PROXY_HOPS=2` for the web service; see "Client addresses")
- [ ] AP-SEC-06: create the `API_PROXY_TOKEN` secret, redeploy and run the verification above
- [ ] AP-SEC-06 follow-ups: optionally replace the `/api/*` rewrite and `src/proxy.ts` with a streaming route handler, so not even the bodies below 1 MB are held in memory before forwarding; restrict the API's ingress to the web service (networking and cost approval); add a per-email sign-in limit across all addresses
- [ ] AP-OPS-04: apply the proposed uptime check, logs-based metrics and alert policies in [`monitoring/`](monitoring/README.md) (needs Sagar's and Claudio's approval: small monthly cost)
- [ ] Cloud SQL backups with point-in-time recovery for `academiapath-db` before production (a production decision: Sagar Patel; it adds storage cost, so Claudio Obregón approves); carried over from the Nov 4 technical handoff (PR #9)
