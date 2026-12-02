# Monitoring and alerting for the API (AP-OPS-04) — proposed, NOT applied

These definitions are **not applied**. Nothing here runs on deploy. Applying them creates billable Cloud Monitoring
resources in `elearning-514315`, so it needs **Sagar's authorization and Claudio Obregón's cost approval** first.
None of the commands below has been run, and their exact flags have not been checked against a live `gcloud`.
Run `gcloud <command> --help` before applying.

They build on what the API emits since AP-OPS-04:

- `GET /api/v1/ready` returns 200 with `"status":"ready"` when the database answers. It returns 503 otherwise.
- Every log line carries `severity` (`INFO`, `WARNING`, `ERROR`, `CRITICAL`, …) and the request id (`reqId`, also sent as the `X-Request-Id` response header).
- A crash (an unhandled rejection or an uncaught exception) writes one `CRITICAL` line with the stack, then the instance exits.

| File | What it watches | Fires when |
| --- | --- | --- |
| `uptime-check-ready.json` | `GET /api/v1/ready` from 3 US regions every 5 minutes, expecting 200 and `"status":"ready"` | (the check itself) |
| `policy-uptime-ready.json` | the uptime check above | it fails from more than one region |
| `policy-api-5xx.json` | Cloud Run `request_count` of `academiapath-api`, class `5xx` | more than 5 errors in 5 minutes |
| `metric-api-error-logs.yaml` + `policy-api-error-logs.json` | API log lines with `severity>=ERROR` | more than 10 in 5 minutes |
| `metric-api-crashes.yaml` + `policy-api-crashes.json` | `CRITICAL` crash lines and Cloud Run "Container called exit" lines | any, within 5 minutes |

Thresholds suit the demo's low traffic. Revisit them once real traffic exists.

## Apply (in this order)

Run these from Cloud Shell in `elearning-514315`, as a person holding the roles in "IAM" below. Replace `<ON_CALL_EMAIL>`
with the team's on-call address. Do not commit that address.

1. Create a notification channel. Keep its id; the policies use it as `CHANNEL_ID`:
   ```bash
   gcloud beta monitoring channels create --project=elearning-514315 \
     --display-name="AcademiaPath on-call" --type=email \
     --channel-labels=email_address=<ON_CALL_EMAIL> --user-labels=app=academiapath
   ```
2. Create the uptime check. Keep the check id it prints; the uptime policy uses it as `CHECK_ID`. The same settings are in
   `uptime-check-ready.json`, for the REST API or Terraform:
   ```bash
   gcloud monitoring uptime create academiapath-api-ready --project=elearning-514315 \
     --resource-type=uptime-url \
     --resource-labels=host=academiapath-api-871079669510.us-central1.run.app,project_id=elearning-514315 \
     --protocol=https --port=443 --path=/api/v1/ready --period=5 --timeout=10 \
     --status-codes=200 --matcher-type=contains-string --matcher-content='"status":"ready"' \
     --regions=usa-oregon,usa-iowa,usa-virginia --user-labels=app=academiapath
   ```
3. Create the two logs-based metrics:
   ```bash
   gcloud logging metrics create academiapath_api_error_logs --project=elearning-514315 \
     --config-from-file=infra/monitoring/metric-api-error-logs.yaml
   gcloud logging metrics create academiapath_api_crashes --project=elearning-514315 \
     --config-from-file=infra/monitoring/metric-api-crashes.yaml
   ```
4. Put the channel and check ids into the policies, then create them. Use a working copy; the files in Git keep
   their placeholders:
   ```bash
   mkdir -p /tmp/ap-alerts && cp infra/monitoring/policy-*.json /tmp/ap-alerts/
   sed -i "s|CHANNEL_ID|<channel id from step 1>|; s|CHECK_ID|<check id from step 2>|" /tmp/ap-alerts/policy-*.json
   for f in /tmp/ap-alerts/policy-*.json; do
     gcloud alpha monitoring policies create --project=elearning-514315 --policy-from-file="$f"
   done
   ```
   Newer `gcloud` releases may also offer `gcloud monitoring policies create` outside `alpha`.

Once the metrics are created, wait about 10 minutes before trusting the log-based alerts. A logs-based metric only
counts entries written after it exists.

## IAM (for the person applying them; no service account changes)

| Role | For |
| --- | --- |
| `roles/monitoring.notificationChannelEditor` | step 1 |
| `roles/monitoring.uptimeCheckConfigEditor` | step 2 |
| `roles/logging.configWriter` | step 3 (logs-based metrics) |
| `roles/monitoring.alertPolicyEditor` | step 4 |

`roles/monitoring.editor` plus `roles/logging.configWriter` covers all four. The running services need nothing new:
Cloud Run already sends their logs and request metrics.

## Estimated monthly cost (estimate; check current Cloud Monitoring pricing before approving)

| Item | Volume | Estimate |
| --- | --- | --- |
| Uptime check | 1 check × 3 regions × every 5 min ≈ 26,000 executions/month | within the free monthly allotment, **≈ US$0** |
| Logs-based metrics | 2 counters, a few samples per minute | within the free metric-ingestion allotment, **≈ US$0** |
| Alert policies | 4 conditions, each evaluating 1–3 time series | **≈ US$1.50 per condition ≈ US$6**, plus well under US$0.10 for time series returned |
| Email notifications | — | free |
| Extra log volume from the new fields (`severity`, trace fields) | ~100–150 bytes more per log line | negligible against the free 50 GiB/month of log ingestion per project |

**Total: about US$6–7 per month**, almost all of it alerting conditions. The per-condition and free-tier figures come
from Google's published pricing as last known and were not re-checked for this proposal. Confirm them on the
Cloud Monitoring pricing page before Claudio approves.

## Remove

```bash
gcloud alpha monitoring policies list --project=elearning-514315 --filter='userLabels.app=academiapath' --format='value(name)'
gcloud alpha monitoring policies delete <policy name> --project=elearning-514315
gcloud monitoring uptime delete <check id> --project=elearning-514315
gcloud logging metrics delete academiapath_api_error_logs --project=elearning-514315
gcloud logging metrics delete academiapath_api_crashes --project=elearning-514315
```
