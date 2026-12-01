#!/usr/bin/env bash
set -euo pipefail

repo=$1
review=$(realpath "$2")
manifest="$review/result.json"
patch="$review/review.patch"
[[ "$TASK_ID" =~ ^[0-9a-f-]{36}$ && "$DIGEST" =~ ^[0-9a-f]{64}$ ]]
jq -e --arg id "$TASK_ID" --arg digest "$DIGEST" \
  '.taskId == $id and .digest == $digest and .agentCode == 0 and (.files | length > 0)' "$manifest" >/dev/null
[[ "$(sha256sum "$patch" | cut -d ' ' -f 1)" == "$DIGEST" ]]
base=$(jq -r '.base' "$manifest")
commit=$(jq -r '.baseCommit' "$manifest")
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
git check-ref-format "refs/heads/$base"
head="pocketworktree/$TASK_ID"

cd "$repo"
existing=$(gh pr list --head "$head" --base "$base" --state all --json url --jq '.[0].url // empty')
if [[ -n "$existing" ]]; then
  printf '## Existing pull request\n\n%s\n' "$existing" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi

if [[ "$(git rev-parse --verify "refs/remotes/origin/$base")" != "$commit" ]]; then
  echo 'The base branch has advanced. Run a new task against the current branch.' >&2
  exit 1
fi

git -c core.hooksPath=/dev/null switch --detach "$commit"
git -c core.hooksPath=/dev/null apply --index --binary "$patch"
git -c core.hooksPath=/dev/null -c user.name='PocketWorktree' -c user.email='pocketworktree@users.noreply.github.com' \
  commit -m "Apply PocketWorktree task $TASK_ID"
if git show-ref --verify --quiet "refs/remotes/origin/$head"; then
  [[ "$(git rev-parse "refs/remotes/origin/$head^{tree}")" == "$(git rev-parse 'HEAD^{tree}')" ]]
  [[ "$(git rev-parse "refs/remotes/origin/$head^")" == "$commit" ]]
else
  git push origin "HEAD:refs/heads/$head"
fi

body=$(mktemp)
printf 'Changes reviewed in PocketWorktree.\n\n## Verification\n\n' > "$body"
jq -r 'if (.checks | length) == 0 then "No repository check was configured." else
  .checks[] | "- " + (if .code == 0 then "Passed" else "Failed" end) + " (exit " + (.code | tostring) + ")"
end' "$manifest" >> "$body"
printf '\n[OpenCode run](%s/%s/actions/runs/%s)\n' "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$SOURCE_RUN" >> "$body"
url=$(gh pr create --base "$base" --head "$head" --title "PocketWorktree task ${TASK_ID:0:8}" --body-file "$body")
printf '## Pull request\n\n%s\n' "$url" >> "$GITHUB_STEP_SUMMARY"
