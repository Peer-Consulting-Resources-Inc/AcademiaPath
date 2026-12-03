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
3. It runs the `academiapath-migrate` job and waits for it. A failed migration stops the deployment before the API changes.
4. It deploys `academiapath-api`, then `academiapath-web`.
5. It smoke-tests `/api/v1/health`, `/api/v1/ready` (must answer 200 and report the commit being deployed as `buildSha`) and the web `/login` page.

A full run takes about 5 minutes. The first one succeeded on November 10, 2026 (commit `98996d1`).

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

**Rollback.** The migrations only add tables, so the previous revision runs on the new schema:

```bash
gcloud run services update-traffic academiapath-api --region=us-central1 --to-revisions=PREVIOUS_REVISION=100
gcloud run services update-traffic academiapath-web --region=us-central1 --to-revisions=PREVIOUS_REVISION=100
```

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

## Rules for changing the deployment

- **No secrets in Git:** they go to Secret Manager and are mounted with `--set-secrets`.
- **New environment variables:** add them to `deploy.yml` and document them in `cloud-run.env.example`. The local `.env.example` covers development only.
- **Runtime identity:** the services run as `academiapath-runtime`, never as the default Compute service account, which has Editor on the whole project.
- **Migrations:** schema changes go through Drizzle migrations. The workflow applies them automatically before the API deploy.
- **Merges deploy:** merging to `main` deploys, so keep `main` green and review infrastructure changes first.

## Known limitations

- **No demo users until the seed job runs.** The database is empty until someone runs `academiapath-seed-demo` (see "Demo users and courses" above). `db:seed:dev` and `db:seed:demo` refuse production, Cloud Run and Cloud SQL.
- **Activation links need a person.** New accounts stay pending until an administrator hands over an activation link (see "Account activation links" above). There is no e-mail delivery, self-registration or password reset.
- **Client IPs.** Without the `API_PROXY_TOKEN` secret, the API counts every proxied request under the web app's address. Activation limits are then shared by everyone, a sign-in lockout applies to every client using that email, and audit records hold no client address. With the secret, all of these are per client (see "Client addresses (AP-SEC-06)" above). Requests sent straight to the API's URL always share one address. A per-email limit across all addresses, against password guessing from many addresses, does not exist yet.
- **Public services.** Both services allow unauthenticated access, which a public demo needs. The API still enforces its own Origin, CSRF and session checks.
- **JSON key.** `GCP_SA_KEY` is a long-lived credential. Replace it with Workload Identity Federation when possible.

## Next steps

- [ ] Seed job for demo users and courses (needed for the November 20 demo): prepared; run it after the AP-025 release (see "Release sequence")
- [ ] Remove the project-wide `roles/storage.objectAdmin` from `academiapath-runtime`; it keeps access to its own bucket
- [ ] AP-040B: after deploying, confirm `GET /api/v1/system/storage` (administrator) shows `ready` / `mounted`, then set `DOCUMENT_STORAGE_MOUNT_CHECK=enforce` on the API in `deploy.yml` (see `docs/storage-integrity.md`)
- [ ] Firebase Authentication on Identity Platform: console setup done; integration pending (see "Firebase Authentication" above and the functional spec)
- [ ] Vertex AI for the tutor and document summaries (the API uses a local mock today)
- [ ] Workload Identity Federation instead of the JSON key
- [ ] Load balancer, custom domain and Cloud Armor before production (then `CLIENT_IP_PROXY_HOPS=2` for the web service; see "Client addresses")
- [ ] AP-SEC-06: create the `API_PROXY_TOKEN` secret, redeploy and run the verification above
- [ ] AP-SEC-06 follow-ups: optionally replace the `/api/*` rewrite and `src/proxy.ts` with a streaming route handler, so not even the bodies below 1 MB are held in memory before forwarding; restrict the API's ingress to the web service (networking and cost approval); add a per-email sign-in limit across all addresses
- [ ] AP-OPS-04: apply the proposed uptime check, logs-based metrics and alert policies in [`monitoring/`](monitoring/README.md) (needs Sagar's and Claudio's approval: small monthly cost)
