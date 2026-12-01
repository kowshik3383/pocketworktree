# PocketWorktree Cloud

[Open the dashboard](https://pocketworktree-cloud.plainleopard8.chatgpt.site). Demo mode runs in your browser. GitHub mode runs OpenCode in a fresh container on GitHub Actions and opens a pull request after you review the patch.

## Set up a disposable repository

1. Copy `.github/workflows/pocketworktree-run.yml`, `.github/workflows/pocketworktree-publish.yml`, `cloud/Dockerfile`, `cloud/run.mjs`, and `cloud/publish.sh` to the same paths on the test repository's default branch. For PocketWorktree itself, these files are included in the cloud feature branch.
2. Under **Settings → Secrets and variables → Actions**, add the variable `POCKET_MODEL` with your OpenCode provider and model ID. Supported provider IDs are `openai`, `anthropic`, `google`, `openrouter`, and `opencode`. Add the matching provider's API key as the Actions secret `POCKET_PROVIDER_KEY`. Optionally set an Actions variable `POCKET_CHECK` with your repository's setup and validation command, such as `npm ci && npm test`.
3. For publishing with the built-in workflow token, enable **Allow GitHub Actions to create and approve pull requests** in the repository's Actions settings. A GitHub App can also perform the publish step. Install it on the repository with **Contents: Read and write** and **Pull requests: Read and write**, then add the Actions variable `POCKET_APP_ID` and the secret `POCKET_APP_PRIVATE_KEY`. Use a GitHub App when PR-triggered workflows should run without approval for the PR creator.
4. Generate a fine-grained GitHub personal access token scoped to your test repository, with **Contents: Read-only**, **Actions: Read and write**, and **Pull requests: Read-only**. Enter it in the dashboard using **Connect GitHub**. It stays in browser memory during the session and authorizes review downloads through the dashboard. It is never passed to OpenCode.
5. After connecting, search the repositories your token can access. Select a repository and base branch, then run a task. Review **Changes** and **Checks**, then select **Open pull request**. The publisher verifies the digest and base commit before pushing its own branch. If the base moves during review, run the task again.

GitHub retains the review artifact for seven days. Public repositories can expose workflow activity and artifacts to others. Use a private test repository for private prompts or changes. Use a dedicated, bounded provider key for the OpenCode job. Keep production credentials out of the worker.

## Build the dashboard

```sh
node cloud/dashboard/build.mjs
```

Deploy the resulting `dist/server/index.js` as an ES module Worker. It serves the dashboard and reads authenticated review artifacts from GitHub. Cloud job history stays in the current browser. GitHub stores the run state, artifacts, branches, and pull requests.
