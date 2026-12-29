#!/usr/bin/env bash
# A failed audit of the packages must reach a person (master list T-071, defect D-087). The last job of
# .github/workflows/audit.yml runs this after both audits, on main: it opens an issue when one of them failed, adds
# to the issue that is open already, and closes that issue after the first run in which both pass.
#
# Until 29 December 2026 a failed audit told nobody. GitHub mails only the owner of the repository about a failed
# timer, and a red run on the Actions page is seen by whoever opens that page: the timer failed on four Mondays in
# a row, from 7 December, and was first read when the owner next wrote.
#
#   NPM, COMPOSER       the result of each audit job as GitHub gives it: success, failure, cancelled or skipped
#   ON_MAIN=yes         the run is on main. Only then is the real issue written or closed: a working branch and a
#                       pull request are read by whoever pushed them
#   PRETENDED=yes       an issue was asked for on purpose, to prove that one is opened: it is written under a
#                       title of its own, and closed. What the audits really found is told as on any run
#   RUN_URL             the page of this run
#   GITHUB_REPOSITORY   owner/name; GH_TOKEN for the `gh` it calls, which may write issues
#
# It writes what it did as a notice of the run. It fails when GitHub refuses it: a failure nobody is told of is the
# fault this script is here to end. Tried, with a stand-in for `gh`, by scripts/test-audit-tell.mjs.
set -euo pipefail
: "${NPM:?}" "${COMPOSER:?}" "${RUN_URL:?}" "${GITHUB_REPOSITORY:?}"
PRETENDED="${PRETENDED:-no}"
ON_MAIN="${ON_MAIN:-no}"
REAL="The audit of the packages failed"
PROOF="Proof: a failed audit of the packages opens an issue"
when="$(date -u +'%Y-%m-%d %H:%M UTC')"
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# One issue per title is kept open and added to. The list is read directly, not searched: a search does not find
# an issue that was opened a moment ago.
open_issue() {
  gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 200 --json number,title \
    --jq "map(select(.title == \"$1\")) | .[0].number // empty"
}
results() {
  echo "- npm, the shop, its API and the scripts: $NPM"
  echo "- Composer, the Laravel admin: $COMPOSER"
  echo
  echo "Run: $RUN_URL"
}
# Writes $body into the open issue of this title, or into a new one; leaves its number in $number.
write_issue() {
  local title="$1" existing url
  existing="$(open_issue "$title")"
  if [ -n "$existing" ]; then
    gh issue comment "$existing" --repo "$GITHUB_REPOSITORY" --body-file "$body" > /dev/null
    number="$existing"
    echo "::notice title=An issue carries this result::#$number — $title (added to the one that was open)"
  else
    url="$(gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --body-file "$body")"
    number="${url##*/}"
    echo "::notice title=An issue carries this result::#$number — $title (opened)"
  fi
}

if [ "$ON_MAIN" != yes ]; then
  echo "::notice title=Not on main::npm: $NPM, Composer: $COMPOSER — what a working branch finds is read on its own run, and no issue is written for it"
elif [ "$NPM" = failure ] || [ "$COMPOSER" = failure ]; then
  {
    echo "The check of the packages for known security advisories failed on $when."
    echo
    results
    echo
    echo "A package this repository installs has a published security advisory that is not on the written list of accepted ones (\`docs/woodex-os/acceptance/advisories.json\`), or an entry of that list is out of date. The first error of each failed job on the run page names every one."
    echo
    echo "To cure it, on a working branch: move the package, or accept the advisory with its reason and a row of the decision log (\`AGENTS.md\`, section 6, \"Packages\"). Composer's packages are moved by the workflow \`composer-update.yml\`; the suite then judges them."
    echo
    echo "This issue is added to by every run on main that fails, and closed by the first one in which both audits pass."
  } > "$body"
  write_issue "$REAL"
elif [ "$NPM" = success ] && [ "$COMPOSER" = success ]; then
  existing="$(open_issue "$REAL")"
  if [ -n "$existing" ]; then
    gh issue close "$existing" --repo "$GITHUB_REPOSITORY" \
      --comment "Both audits pass again on main, on $when: no advisory that is not on the written list. Run: $RUN_URL" > /dev/null
    echo "::notice title=The issue is closed::#$existing — both audits pass again"
  else
    echo "::notice title=Nothing to tell::both audits pass, and no issue was open"
  fi
else
  # Cancelled or skipped: neither a finding nor a pass. An open issue stays open.
  echo "::notice title=Nothing to tell::npm: $NPM, Composer: $COMPOSER — neither a failure nor a pass of both"
fi

if [ "$PRETENDED" = yes ]; then
  {
    echo "This issue was asked for on purpose on $when, to prove that a failed audit of the packages opens one. Nothing is wrong unless a line below says failure. The run that wrote it closes it."
    echo
    results
  } > "$body"
  write_issue "$PROOF"
  # A proof leaves nothing open behind it.
  gh issue close "$number" --repo "$GITHUB_REPOSITORY" \
    --comment "Closed by the run that wrote it: this was a proof that a failed audit of the packages opens an issue, and the proof is done." > /dev/null
fi
