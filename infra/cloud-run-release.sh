#!/usr/bin/env bash
# AP-OPS-10: moves Cloud Run traffic for deploy.yml and rollback.yml, so a new revision gets traffic only after it passed
# its tests. deploy.yml deploys each service without traffic, tagged "candidate", and calls, in this order:
#
#   record      remembers the revision that serves each service now; changes nothing
#   test-api    tests the new API revision at its own (tagged) URL
#   test-web    tests the new web revision at its own (tagged) URL
#   switch-api  sends all traffic to the new API revision
#   test-both   tests the new web revision, still without traffic, against the new API
#   switch-web  sends all traffic to the new web revision
#   keep-old    after a failed or cancelled run: puts back any service that had already switched
#
# rollback.yml calls "roll-back": both services return to the revision tagged "previous" (the one that served before the
# last successful deployment). No build, no migration, no new revision.
#
# The web image has the API's public address built in (Next.js fixes its rewrites when it builds), so the new pair can only
# be tested together once the API has switched: that is test-both, while people still use the previous web revision.
set -euo pipefail

: "${API_SERVICE:?}" "${WEB_SERVICE:?}" "${REGION:?}"

# Standard error, because some callers capture standard output; GitHub reads its commands from both.
error() { echo "::error::$*" >&2; }
fail() { error "$@"; exit 1; }
# Passes a value on to the next steps of the workflow.
save() { echo "$1=$2" >> "$GITHUB_ENV"; }

describe() { gcloud run services describe "$1" --region="$REGION" --format=json; }

# The revisions with traffic, in the service's settings and in what it reports: a single name unless traffic is split or
# still moving.
with_traffic() {
  jq -r '.status.latestReadyRevisionName as $latest
    | [(.spec.traffic[]?, .status.traffic[]?) | select((.percent // 0) > 0) | .revisionName // $latest // empty]
    | unique | join(" ")' <<<"$1"
}

# "REVISION URL" of a tag, or nothing.
tagged() {
  jq -r --arg tag "$2" '[.status.traffic[]? | select(.tag == $tag)][0] | if . then "\(.revisionName) \(.url)" else "" end' <<<"$1"
}

# move SERVICE REVISION TAG_FLAG: all traffic to one revision, and the tag change, in a single update.
move() { gcloud run services update-traffic "$1" --region="$REGION" --to-revisions="$2=100" "$3"; }
# The flag that puts the tag "previous" on a revision, or removes it when there is none.
previous_is() { if [ -n "$1" ]; then echo "--update-tags=previous=$1"; else echo "--remove-tags=previous"; fi; }

# A few retries cover a cold start and a URL that has just been created.
get() { curl --fail --silent --show-error --max-time 60 --retry 5 --retry-delay 3 --retry-all-errors "$@"; }

# check_build URL COMMIT: readiness answers 200 (the database is reachable) from the image built from that commit. Repeated
# for a moment, because traffic takes a few seconds to move.
check_build() {
  local ready="" sha="" try
  for try in 1 2 3 4 5 6 7 8 9 10; do
    if [ "$try" -gt 1 ]; then sleep 3; fi
    ready="$(get "$1/api/v1/ready")" || return 1
    sha="$(jq -r '.buildSha' <<<"$ready")" || return 1
    if [ "$sha" = "$2" ]; then echo "Ready at $1: ${ready}"; return 0; fi
  done
  echo "$1 reports build ${sha}, expected $2." >&2
  return 1
}

record() {
  local name service found json live older
  for name in API WEB; do
    service="${name}_SERVICE"; service="${!service}"
    live=""; older=""
    # On its own line, so that an error here stops the run instead of looking like a first deployment.
    found="$(gcloud run services list --region="$REGION" --filter="metadata.name=${service}" --format='value(metadata.name)')"
    if [ "$found" = "$service" ]; then
      json="$(describe "$service")"
      live="$(with_traffic "$json")"
      if [[ "$live" == *" "* ]]; then
        fail "Traffic of ${service} is split or still moving (${live}). Send all of it to one revision, then deploy again. Nothing was changed."
      fi
      older="$(tagged "$json" previous)"
    fi
    save "${name}_OLD" "$live"
    save "${name}_OLDER" "${older%% *}"
    echo "${service}: ${live:-first deployment, nothing serves yet}"
  done
}

# candidate NAME: finds the revision this run deployed and passes NAME_NEW and NAME_NEW_URL on.
candidate() {
  local service="$1_SERVICE" old="$1_OLD" json
  service="${!service}"
  json="$(describe "$service")"
  read -r NEW NEW_URL <<<"$(tagged "$json" candidate)" || true
  if [ -z "$NEW" ] || [ -z "$NEW_URL" ] || [ "$NEW" = "${!old}" ]; then
    fail "The new revision of ${service} was not found under the tag candidate."
  fi
  save "$1_NEW" "$NEW"
  save "$1_NEW_URL" "$NEW_URL"
  echo "Testing ${NEW} at ${NEW_URL}"
}

test_api() {
  candidate API
  { get "${NEW_URL}/api/v1/health" && echo && check_build "$NEW_URL" "$GITHUB_SHA"; } \
    || fail "The new API revision ${NEW} failed its smoke test, so it gets no traffic."
}

test_web() {
  candidate WEB
  { get --output /dev/null "${NEW_URL}/login" && get "${NEW_URL}/api/v1/ready" && echo; } \
    || fail "The new web revision ${NEW} failed its smoke test, so it gets no traffic."
}

switch_api() { move "$API_SERVICE" "$API_NEW" "$(previous_is "$API_OLD")"; }
switch_web() { move "$WEB_SERVICE" "$WEB_NEW" "$(previous_is "$WEB_OLD")"; }

test_both() {
  check_build "$API_URL" "$GITHUB_SHA" || fail "The API does not answer from the new revision ${API_NEW} after the switch."
  { get --output /dev/null "${WEB_NEW_URL}/login" && check_build "$WEB_NEW_URL" "$GITHUB_SHA"; } \
    || fail "The new web revision ${WEB_NEW} failed its smoke test against the new API, so it gets no traffic."
}

# put_back NAME: all traffic on the revision that served before this run, unless it never left.
put_back() {
  local service="$1_SERVICE" old="$1_OLD" older="$1_OLDER" json now="" try
  service="${!service}"; old="${!old}"; older="${!older}"
  if [ -z "$old" ]; then
    echo "${service}: first deployment, there is no earlier revision to keep."
    return 0
  fi
  if json="$(describe "$service")"; then now="$(with_traffic "$json")"; fi
  if [ "$now" = "$old" ]; then
    error "${service} did not change: ${old} keeps serving."
    return 0
  fi
  for try in 1 2 3; do
    if [ "$try" -gt 1 ]; then sleep 5; fi
    if move "$service" "$old" "$(previous_is "$older")"; then
      error "${service} was switched back: ${old} serves again."
      return 0
    fi
  done
  error "${service} could NOT be switched back. Run now: gcloud run services update-traffic ${service} --region=${REGION} --to-revisions=${old}=100"
  return 1
}

keep_old() {
  if [ -z "${API_OLD+set}" ] || [ -z "${WEB_OLD+set}" ]; then
    echo "The run stopped before it deployed anything: traffic was not touched."
    return 0
  fi
  local failed=0
  put_back WEB || failed=1
  put_back API || failed=1
  return "$failed"
}

roll_back() {
  local api web api_live web_live api_to web_to api_url web_url build ready
  api="$(describe "$API_SERVICE")"
  web="$(describe "$WEB_SERVICE")"
  api_live="$(with_traffic "$api")"
  web_live="$(with_traffic "$web")"
  read -r api_to api_url <<<"$(tagged "$api" previous)" || true
  read -r web_to web_url <<<"$(tagged "$web" previous)" || true
  if [ -z "$api_to" ] || [ -z "$web_to" ]; then
    fail "There is no previous revision to roll back to (tag previous). Nothing was changed."
  fi
  if [ "$api_live" = "$api_to" ] && [ "$web_live" = "$web_to" ]; then
    echo "::notice::Both services already serve their previous revision (${api_to}, ${web_to}). Nothing was changed."
    return 0
  fi

  # Tested first, like a new revision; this also wakes them up.
  { ready="$(get "${api_url}/api/v1/ready")" && build="$(jq -r '.buildSha' <<<"$ready")" && get --output /dev/null "${web_url}/login"; } \
    || fail "The previous revisions (${api_to}, ${web_to}) do not answer. Nothing was changed."

  # The reverse of a deployment: the web app first, since an earlier web app works with a later API. The tag candidate goes
  # away because a tag on a revision that never started would block the traffic change.
  if [ "$web_live" != "$web_to" ]; then move "$WEB_SERVICE" "$web_to" --remove-tags=candidate; fi
  if [ "$api_live" != "$api_to" ]; then
    move "$API_SERVICE" "$api_to" --remove-tags=candidate \
      || fail "The web app is back on ${web_to}, but the API still serves ${api_live}. Run this workflow again."
  fi
  { check_build "$API_URL" "$build" && get --output /dev/null "${WEB_URL}/login" && check_build "$WEB_URL" "$build"; } \
    || fail "Traffic is back on ${api_to} and ${web_to}, but the site does not answer as expected."
  echo "::notice::Rolled back to build ${build}: ${api_to} and ${web_to}."
}

case "${1:-}" in
  record | test-api | test-web | switch-api | test-both | switch-web | keep-old | roll-back) "${1//-/_}" ;;
  *) echo "usage: cloud-run-release.sh record|test-api|test-web|switch-api|test-both|switch-web|keep-old|roll-back" >&2; exit 2 ;;
esac
