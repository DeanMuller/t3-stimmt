# Source control

T3 Code integrates with GitHub, GitLab, Forgejo, Gitea, Bitbucket Cloud and Data Center, Azure DevOps, GitCafe, Cursor Origin, Linear, and Jira Cloud to clone/publish repos, review and merge pull requests, manage issues, and watch CI.

## Connect an account

Install Git and authenticate on the machine running your T3 Code server (for remote environments, do this on the remote machine), then click **Rescan** in **Settings → Source control & issues**.

| Host                      | Setup                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub**                | 1) Save a token in **Settings → Source control & issues → GitHub**, 2) set `GH_TOKEN` (`GH_ENTERPRISE_TOKEN` + `GH_HOST` for Enterprise), or 3) sign in with [GitHub CLI](https://cli.github.com/) 2.81.0+ (`gh auth login`; use `--hostname` for Enterprise). Pick accounts or disable hosts in Settings when multiple `gh` logins exist.                                                                                |
| **GitLab**                | Install [GitLab CLI](https://gitlab.com/gitlab-org/cli) and run `glab auth login`. Images and videos uploaded to a private project's merge requests load through this login on GitLab 17.4+; older versions show them as unavailable.                                                                                                                                                                                     |
| **Forgejo / Gitea**       | Install [`fj`](https://codeberg.org/forgejo-contrib/forgejo-cli) (`fj --host https://your-server auth add-token`) or [`gt`](https://gitea.com/gitea/cli) 2.0+ (`gt auth login --host https://your-server`; it replaces the archived `tea`, so sign in again). Prefers `fj`, falls back to `gt` (use `gt` for subpath-hosted servers). Use full URLs when multiple servers exist.                                          |
| **Bitbucket**             | Save a repo/project/workspace **Access token** or **Atlassian email + API token** (see [Bitbucket tokens](#bitbucket-tokens) for what access each token needs) in **Settings → Source control & issues → Bitbucket**, or set `T3CODE_BITBUCKET_ACCESS_TOKEN` / `T3CODE_BITBUCKET_EMAIL` + `T3CODE_BITBUCKET_API_TOKEN` in the server env (or [`service.env`](./background-service.md#configure-the-service-environment)). |
| **Bitbucket Data Center** | Save your **Server URL** and an **HTTP access token** in **Settings → Source control & issues → Bitbucket Data Center** (see [Bitbucket Data Center](#bitbucket-data-center)).                                                                                                                                                                                                                                            |
| **Azure DevOps**          | Install [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/), run `az extension add --name azure-devops`, then `az login`.                                                                                                                                                                                                                                                                                           |
| **GitCafe**               | Save a token in Settings, set `CAFE_TOKEN` (+ `CAFE_HOST`), or install `@gitcafe/cli` and run `cafe auth login --host https://git.cafe/api`. Line comments are not yet supported; stack merges/updates are native.                                                                                                                                                                                                        |
| **Cursor Origin**         | Install [Origin CLI](https://cursor.com/docs/origin/cli) and run `origin auth login` (`origin auth setup-git` if push prompts for credentials). Uses private HTTPS repos; GitHub-mirrored PRs stay on GitHub.                                                                                                                                                                                                             |
| **TanStack Source**       | Save a token in Settings, set `SRC_TOKEN`, or run `src auth login --web`. Supports live CI logs, private PRs on public repos, and issues.                                                                                                                                                                                                                                                                                 |

### Several GitHub accounts

With more than one `gh` login on a host, pick a login per repository owner (such as your company's organization) under **Settings → Source control & issues → GitHub**, and per repository in a project's **Source control** settings. A repository's choice wins over its owner's, then the host's account, then the active `gh` login; a login `gh` no longer holds falls through to the next. A saved token or `GH_TOKEN` still wins over every choice. Choices are set on web and desktop.

The choice covers T3 Code's own GitHub reads and writes, and agents: Codex, Claude, Antigravity, OpenCode, Pi, Muse, Kiro, and ACP registry agents get the chosen login's token as `GH_TOKEN` on github.com and GHE.com, so `gh` in their session acts as that account. Cursor and external OpenCode servers keep their own credentials, as does GitHub Copilot unless its instance sets `COPILOT_GITHUB_TOKEN`, and on GitHub Enterprise Server agents keep `gh`'s login for that host. A provider instance that sets its own `GH_TOKEN` or `GITHUB_TOKEN` keeps it. Claude picks up a changed choice on its next turn; other agents keep the token they started with until their session restarts, so stop the thread or restart the server after changing an account. Git clone, fetch, and push keep using Git's own credentials.

Update the server and every connected client before using these choices: an older client can drop them when it changes a host's account.

### Bitbucket tokens

- **Access token**: Create it in the settings of the repository, project, or workspace it should reach. It reaches nothing else. Give it read and write access to repositories and pull requests. A read-only token can show pull requests but cannot open, comment on, or merge them. For agents to read the logs of a failed pipeline, also give it read access to Pipelines; to run the pipeline again, write access too. To publish new repositories, use a workspace access token and also give it the `repository:admin` scope. A repository or project access token cannot publish.
- **Atlassian email + API token**: The token reaches every repository your Atlassian account can. Click **Create an API token** under the API token field. It opens Atlassian's token page with the Bitbucket app, every scope T3 Code uses, and a 30-day expiry already selected. You can change the expiry before you create the token. The scopes are `read:user`, `read:workspace`, `read:repository`, `write:repository`, `admin:repository`, `read:pullrequest`, `write:pullrequest`, `read:pipeline`, and `write:pipeline` (each ending in `:bitbucket`). `admin:repository` is only needed to publish new repositories. `read:pipeline` lets agents read the logs of a failed pipeline, and `write:pipeline` lets them run it again; a token created without them keeps working for everything else. Use the same scopes for a token you set in the server env. A saved access token wins over the API token, so clear the **Access token** field when you switch to an API token.

### Bitbucket Data Center

For a Bitbucket your company runs itself, version 8 or later. Bitbucket Cloud (`bitbucket.org`) has its own settings, and you can use both.

- **Server URL**: The address you open Bitbucket at, such as `https://git.example.com` or `https://example.com/bitbucket`. The host can have any name. SSH remotes are recognized too, even when SSH uses another host name.
- **HTTP access token**: In Bitbucket, open **Manage account → HTTP access tokens** and create one with write access to repositories. Everything you do from T3 Code is done as the account the token belongs to. Creating repositories in a project also needs admin access to that project.

Name repositories as `PROJECT/repository`, or `~user/repository` for a personal one. Tasks show as unresolved comments, and resolving one completes the task. T3 Code connects to one Data Center server at a time.

> Note: Git `push` and `clone` still require Git SSH/HTTPS credentials on the server, separate from API tokens.

> Note: With several `gt` servers and no `fj` login, `owner/repo` and newly published repositories go to `gt`'s default server (`gt config set default_host https://your-server`). With several `gt` accounts on one server, pick one with `gt auth switch <user> --host https://your-server`. If an SSH remote uses a different host name than the server's web address, run `gt config set ssh_host <ssh-host> --host https://your-server`.

## Show Git actions

Web and desktop hide **Git actions** by default, even after an update if you have no saved preference. To show the row, turn on **Git actions** in the thread details card's right-click menu or in **Settings → Appearance → Thread details**.

Select **Cancel** during **Push** or **Commit & push** to stop the action. This keeps any completed commits and won't undo a push the remote already accepted.

## Start, clone, or publish a project

- **New project**: Run **New project** from the command palette (`Cmd/Ctrl+K`) or **Add Project** to initialize a new Git repo in `~/.t3/projects/<slug>` with a README, icon, and first commit (optionally creating a private GitHub repo).
- **Clone**: Use **Add Project** to pick a host (enable non-GitHub hosts in **Settings → Source control & issues**) or paste a Git URL or web page URL. Cloning runs in the background so you can draft your first prompt immediately; falls back to HTTPS if SSH auth fails, and to SSH if GitHub HTTPS auth fails. Enable **Clone into host folders** (**Settings → Threads**, or **Source control** on mobile) for `ghq`-style `<host>/<owner>/<repo>` paths.
- **Publish**: For a local repo without a remote, choose **Publish Repository** in [Git actions](#show-git-actions) to create the remote, add `origin`, and push commits.

## Review turn changes

A turn's diff shows only that turn's own edits, commits, and conflict fixes—excluding unrelated files brought in by a pull, merge, or rebase. Use the branch comparison to view everything changed against your base branch.

- **Commits view** (web/desktop): Switch the Diff pane source picker to **Commits** to inspect the latest 100 local commits one by one.
- **Commit links**: Links to local commits open in the Diff pane (follows **Settings → Diffs → Open pull requests in T3 Code**; `Cmd/Ctrl+Click` opens in browser).
- **Multi-repo projects**: Use the repository picker in the Diff pane and expand per-repo rows in thread details. See [Projects with several repositories](./multi-repo-projects.md).

## Create, review, and merge pull requests

- **Create**: Commit, push, and open PRs from a thread's [Git actions](#show-git-actions). Configure AI-generated commit/PR writing style in **Settings → Source control & issues → Commits & pull requests** (**Repository conventions** or **Custom instructions**).
- **Review**: Open **Pull requests** to inspect diffs, comments, checks, commits, and request reviewers. Draft line comments stay local until submitted. If new commits are pushed while you review, click **Load new commits** before merging or submitting.
- **Saved views**: Save and update filter/sort setups under **Views → Save current view** (stored per device).
- **Mark files viewed**: Check off files in the **Code** tab to collapse them (reopens as **Changed** on new pushes). Syncs natively with GitHub; stored on your T3 Code server for other hosts.
- **Mobile**: Open **Pull requests** across environments (cached lists, details, guides, and diffs stay readable offline). Tap **Work on PR** to start a worktree thread on the PR's branch.
- **Quick actions & options**:
  - Enable **Remove agent credits when merging** in **Settings → Source control & issues** to strip recognized agent co-author/generated-by trailers on GitHub merge/squash commits (keeps human co-authors).
  - Hold `Shift` in the GitHub PR list (web/desktop) to drag-close multiple PRs (`Esc` cancels).
  - GitHub, GitLab, Azure DevOps, and Bitbucket Data Center support auto-merge; GitHub also supports approving fork workflows and opening revert PRs.
  - Azure DevOps comments must be edited on the host site; Bitbucket Cloud cannot reopen declined PRs.

### Review guides (beta)

Turn on **Settings → Source control & issues → Review guides** to add a **Guide** tab to pull requests. Click **Write guide** to have Claude or Codex read the PR in a temporary read-only checkout and produce an ordered tour of the change (highlighting **Look closely** spots and grouping mechanical changes at the end).

- Customize emphasis/ordering via **Review guide instructions** in **Settings → Source control & issues** (project-overridable).
- On web, select lines in any stop to add review comments or ask an agent about that stop.
- Agents can also generate guides for multiple PRs when asked. Choose **Rewrite guide** from the PR's **⋯** menu after new pushes.

### Pull request sharing across environments

Disabled by default. In **Settings → Environments → Pull request sharing** (**Pull request routing** on mobile), opt in trusted environments to **Read PRs** or **Read and act** so review reads/actions can route through another connected environment signed into the same account on the same host (credentials never leave their machines). Enable on both source and target environments; only grant **Read and act** to environments you control.

## Linked pull requests and watching

Threads can link multiple PRs (even across repos on the same host). Creating a PR via Git actions, `gh pr create`, `glab mr create`, or an agent's `link_pull_request` links it automatically; manage links from **Linked items** or the command palette.
For a custom review URL, give the agent the full URL, repository path, and numeric review ID.
Without a supported hosting integration, the link is saved but its status cannot be tracked.

- **Agent PR tools**: Agents can read, open, update, comment on, and merge PRs in the thread's repo using your configured sign-in (refusing merges if the head moved since last read).
- **Watch / babysit a PR**: Ask an agent to watch or babysit a PR (or toggle it in **Linked items** / click the eye icon in thread details). The server checks watched PRs every 2 minutes. On hosts like Forgejo that offer separate check results but no live updates, it also polls running checks every 30 seconds. It wakes the agent when a check fails or needs maintainer approval, required checks pass, someone else comments or reviews, a conflict appears, the PR leaves the merge queue, or the PR merges or closes.
  - Watched threads stay in the **Working** section while checks run (or until merge/close if the agent is waiting to act) and never auto-settle.
  - Watching stops automatically on merge/close, Stop, settle/archive, 10 comment-only wakes in a row, or 8 consecutive read failures. Subagents cannot watch PRs—the parent thread watches instead.

## GitHub stacks

The Pull requests page displays stack layer positions and navigation:

- **Merge stack**: Merges the selected PR and every open layer below it together, respecting branch rules and merge queues.
- **Rebase stack**: Updates remote branches bottom-to-top without modifying your local checkout (may rewrite history and restart checks).

## Issues

Open **Issues** from the sidebar utility row or **Open issues** in the command palette to browse, filter, search, save views, comment, edit, and transition issues across GitHub, GitLab, Azure DevOps, Forgejo, Linear, and Jira Cloud.

- **Linear**: Connect an API key in **Settings → Source control & issues** and bind one or more teams per project (supports multiple Linear accounts). Agents file new issues in the first bound team unless another is named. An issue linked by its full URL needs no binding: any thread, No project threads included, can open and change an issue from a connected workspace, as far as your Linear account allows.
- **Jira Cloud**: Connect your site (`yourteam.atlassian.net`), account email, and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) in **Settings → Source control & issues**, then bind Jira projects (supports multiple Jira sites and accounts). Issues move along their workflow's transitions; reactions and linked pull requests are not available, and new issues are filed as a Task. On a Jira Service Management issue, a comment is an **Internal note** the customer never sees unless you switch it to **Reply to customer** before sending.
- **Link to threads**: Click **Link to this thread** on an issue beside a thread (or let agents call `link_issue`) to track it in **Linked items**.
- Remote issue writes require the `source-control:write` scope.

## Scan and run Asana tasks

In the web or desktop app, open **Asana tasks → Auto-run**. Connect Asana first and choose the workspace in **My tasks**. Each T3 environment has one scan configuration for its connected account and selected workspace. Switching workspaces pauses the previous schedule. Saving a configuration for a different workspace replaces the previous configuration and results.

The first visit opens configuration. After setup, **Overview** shows tasks needing attention, running work and the most recent batch. Open a row to review a failure or a local change. **Map** shows how up to four tasks move through a batch. **List** shows the result for each task and is the default for larger batches.

1. Choose a T3 project next to each Asana project you want to include. Choose **Show all workspace projects** to include a project before you have an assignment there.
2. In **Excluded statuses → Filters**, choose the statuses to leave out of manual and scheduled scans. If you already hide statuses in **My tasks**, choose **Use filters from My tasks** to copy them once. Later changes in either view stay separate. Turn a status off to include it in the next scan.
3. Set the branch prefix and suffix. For example, `feature/` and `-cron` produce the preview `feature/MI-315-cron` for `MI-315`.
4. Select **Save settings**, then **Scan now**. Open **Triage** or choose **Review tasks**. Expand the excluded count to see which statuses were applied. Expand a task to see its target project and proposed branch. Changing the selected projects or branch pattern clears the previous preview.
5. Optionally enable **Scheduled scans** in **Configure**. Scans run every 15, 30, or 60 minutes while the T3 server is running. You can close the dashboard. The sidebar shows an active scan, and **Scan history** lists the last 20 attempts. **Pause** stops future scans and leaves manual scans available.

Scans read incomplete tasks assigned to the connected Asana user. The scanner skips work that is blocked, in progress, waiting for information, in review or ready for release. If a task ID in the title disagrees with its custom ID, check both in **Task ID conflicts**. For eligible tasks, the scanner looks for the ID in T3 threads, local and remote-tracking branches, local commit subjects and open pull requests. A matching branch, open pull request or running thread keeps a task out of the selection. A thread without a matching commit also counts as existing work. Incomplete checks prevent a local run.

If the latest comment requests more work after the most recent matching commit, look under **Filters → Follow-up requests**. Expand the task to compare the commit date with the feedback. Approvals and delivery updates alone do not reopen work. Eligible follow-ups appear in **Needs review**, even when their complexity is low. Enter a brief describing the remaining change before starting a run. T3 checks the task and Git history again at launch.

English and Dutch rules estimate complexity from the task, comments, subtasks and dependencies. Expand a task to see the matched term and its source or the model’s explanation. Displaying an existing price and changing how it is calculated carry different risks. To get a second estimate, enable **Estimate complexity with Claude Haiku 5.5** in **Configure**, then scan again. The scanner sends the title and excerpts of the description, recent comments, the matching commit date when available, and subtask names to Claude Haiku 5.5 for tasks that need scoring. Provider charges may apply. If the estimate fails, the task needs review.

In **Configure → Model and effort by complexity**, choose a model for **Low**, **Medium** or **Unclear** tasks. Choose a reasoning level if the model supports it. **Reset** restores the project default for that level. These choices apply to local runs across the mapped projects. High-complexity tasks require manual work.

Expand a scored task to change its complexity. Select **Use estimate** to undo your change. Corrections persist across scans of unchanged tasks. They cannot bypass existing work, an incomplete check, a dependency or a sensitive operation. Scan history keeps the original counts.

Scans never start implementation work. To start work yourself, choose **Available to run** and select up to three tasks. Tasks with unclear scope need a brief. High-risk tasks, missing or conflicting IDs and incomplete checks stay out of the selection.

1. In **Configure**, expand the settings below each mapped project and choose a **Verification** option. **Local page** is the default.
2. Enter any required brief under the selected task, then choose **Review selection**. Check the project, model, reasoning level and proposed branch. If a scan changes your selection, choose **Review latest tasks** and check your instructions again. Adjust the base branch or verification for individual tasks as needed. **Run locally** rechecks the selection and starts a supervised thread in a separate worktree for each task. Model usage charges may apply.
3. Follow **Local runs** or the sidebar indicator. Open a thread to respond to questions and permission requests. **Stop run** interrupts the turn and keeps the worktree and its changes. The host runs Playwright after the thread finishes. Use **Verify again** to change the check without starting another thread.
4. Review the diff and screenshots. **Check conflicts** tries the verified changes against a local copy of the staging branch without approving the task. **Approve for batch** adds the verified version to a local test group. Use **Undo approval** to return to review.

### Test a batch locally

Set **Staging branch** in **Configure** before starting new tasks. The default is `staging`. T3 uses the locally cached `origin` branch when available and falls back to the local branch. Update your Git references first if you need the latest changes. The report shows the branch and commit tested.

**Batches** groups approved tasks by project, staging branch and site check. Choose up to ten tasks, then select **Test batch locally**. For tasks verified using **Local page**, choose **Verify for batch** and run a Magento or Craft CMS check before approval. A page already running in a task worktree cannot verify combined changes.

T3 applies the verified changes to a temporary worktree. Conflicts stop the batch before site setup. Otherwise T3 builds one site and repeats each task’s checks on it. Open the report to see progress, conflicting files, warnings, failures and screenshots. **Stop batch** cancels the check and keeps the original task worktrees.

In a failed report, choose **Exclude from selection** to leave that task out of the next local test. You can select it again in **Batches**. Excluding a task keeps its changes and approval. After editing a task, verify it again and renew its approval. T3 keeps the latest 20 working reports for your Asana account and workspace. Fully archived reports have a separate history. These checks do not update staging, push branches, deploy, open pull requests or post to Asana.

### Choose a local check

**Local page** checks the URL and text returned by the thread. If the check needs input, start the worktree’s dev server on the T3 host. Enter a loopback URL with a port above 1023, without credentials, query or fragment. Enter text that must appear at both desktop and mobile widths and choose **Verify locally**. The check allows same-origin GET and HEAD requests.

**Magento cart** opens a simple product, checks quantity controls when present, adds two units to a guest cart and verifies the SKU, quantity and subtotal. Enter a product path such as `garden-shears.html`, or leave it blank to select an in-stock product. The check also looks for an unavailable product. It never places an order.

**Craft CMS navigation** opens a public page, follows an internal link to a page with a different heading and navigates back. Choose a listing such as `news/` with a visible link in its main content. Leave the path blank to start at the homepage. No forms are submitted.

Both site checks run at desktop and mobile sizes. Add expected text to check something specific to your task. Use a relative path with the site's usual trailing slash. Avoid pages that require redirects, sign-in or remote assets.

Use a trusted worktree and a development database suitable for testing. The T3 host needs Bash, local Docker and Playwright CLI. Start the mapped DDEV project once to prepare its images and volumes, then stop it before testing. The checks use DDEV MySQL 8.0 or 8.4, PHP 8.1–8.5 and locally cached `alpine:latest` and `nginx:alpine` images.

- Both checks reuse the mapped project's installed Composer dependencies. Check that they suit your base branch. Tasks that change Composer dependencies need a separate check.
- Magento needs DDEV OpenSearch and builds the default storefront theme.
- Craft uses the `web` document root. For Vite projects, T3 builds the frontend inside the copy using Linux-compatible `node_modules` from the worktree or the mapped project. Install dependencies in DDEV first. The check runs offline.

T3 runs one site check at a time. It copies the local database and worktree into a temporary environment with external services blocked. Allow enough disk space for the copy. T3 removes the temporary resources after verification and keeps screenshots from passing checks. If setup or testing fails, fix the reported issue and select **Verify locally** again.

A passing check confirms the interactions described above. Review the screenshots for visual issues. The review flags a different Composer lockfile or images that failed to load in the viewport. For sites using remote media, you can put a local copy of public assets in `asana-site-media/<DDEV project name>/` under the host's data directory. Use paths relative to `pub/media/` for Magento product images and to the public asset URL for Craft.

Select **Example batch** to explore a simulated deployment with sample tasks and your branch naming settings. Expand **View batch** to see how the branches reach staging. Open a completed task to inspect its example screenshots, unposted Asana draft and pull request. Choose **Exit example** to return to your real results.

### Deploy an approved batch to staging

Deployment is off by default. Scheduled scans never deploy. Only enable it for a trusted staging site that can safely receive guest cart requests. The T3 host needs Git push access, a Git identity and, for GitHub Actions and pull requests, an authenticated GitHub CLI.

1. Make sure a push to the staging branch triggers your deployment. Have the site serve its deployed full Git commit ID as plain text at a path such as `/revision.txt`. Update this file only when the deployment is ready. Serve it without caching or redirects. The current site revision must already match the staging branch before the first push.
2. In **Configure**, enable **Allow staging deployments** for the selected project. Enter the GitHub.com repository as `owner/repository`, its staging branch, the HTTPS staging origin and the revision path. Use a distinct staging host and branch, such as `https://staging.example.com` and `staging`. If GitHub Actions deploys your site, enter the workflow filename as well. Leave it empty for a pipeline that reports readiness through the revision file alone.
3. If HTTP Basic Auth is enabled, protect the revision file and site with the same login. T3 tries the staging default when challenged. For a different login, choose a [configured 1Password provider](./secrets.md) and enter the login item as `op://vault/item`. The item needs username and password fields. Never paste credentials into the URL.
4. Save the settings and test a local batch. Open the passing report and choose **Review staging**, or open it from **Staging**. Choose **Review deployment** and check the destination, tested base and tasks. Confirm with **Push once to staging**. T3 checks the approvals and remote branch again, then pushes the tested files in a single commit. If the branch or task changed, refresh your Git references, verify the tasks again and test a new batch.
5. T3 waits up to 15 minutes for the selected workflow and site revision, then repeats the site checks on staging. Compare each task’s desktop and mobile screenshots. The comparison is visual. A passing browser check cannot detect every layout problem.

For projects with staging enabled, task branches start from `master`. Keep the edits uncommitted in their task worktrees until delivery. Use a task prefix such as `feature/` that stays distinct from the deployment branches.

**Stop batch** stops local work. **Stop verification** stops T3’s staging checks. A push or deployment already in progress on the server can still finish. **Retry verification** checks the existing commit without pushing it again. If the remote still points to the original commit, T3 asks you to confirm a new push separately.

### Deliver each task

After every staging check passes, choose **Review delivery** or open the verified batch in **Delivery**. Expand a task to compare local and staging screenshots. Review the English or Dutch draft, edit it and choose **Copy text**. Download the staging screenshots and attach them yourself. T3 never posts the draft to Asana. Your edits stay separate for each task and language while you move between auto-run sections. Copy anything you want to keep before leaving or reloading the dashboard.

For each task, choose **Review pull request**, check the repository and branch, then confirm **Open PR to master**. T3 checks staging again and publishes only that task’s patch on a new branch based on `master`. Keep your local Git history current. If a branch already exists, T3 will only reuse the exact commit it previously prepared for this operation. The original task worktree keeps its local changes. T3 leaves the pull request open for review and never merges it.

To clear a task from **Delivery**, choose **Archive** on its row. Choose **Undo** to reverse it immediately. You can do this before or after opening a pull request. The task also leaves **Needs attention** in Overview. Archiving leaves the Asana task, pull request and worktree unchanged.

Open **Delivery → Archived** to follow a saved Asana or pull request link. Choose **Restore** to bring a task back. Select **View task** in the confirmation to jump to it. Restoring a task gives its report a fresh place in the working history. If every visible task in its batch already has a pull request, look under **All PRs created**. The archive is shared across devices connected to the same T3 environment and Asana workspace.

T3 keeps screenshots for up to 20 fully archived reports. Archiving an expired report again leaves those screenshots intact. Archived tasks remain available after their reports leave either history. Choose **Show older deliveries** to load earlier records. If the original run or verification has expired, you can still follow saved Asana and pull request links. Run the task and verify it again before opening a new pull request.

## Troubleshooting

- **Not authenticated**: Run the host's CLI login on the server and click **Rescan** (for Bitbucket/tokens, verify Settings or server env vars).
- **GitHub verification fails**: Upgrade `gh` to 2.81.0+ or save a token in Settings.
- **Push fails**: Check Git SSH/HTTPS credentials separately from API auth.
- **Background fetch or start from origin cannot authenticate, but `git fetch` works**: These fetches never prompt, so T3 Code clears `GIT_ASKPASS` for them. If a helper that never opens a dialog or waits for input supplies your credentials, set `T3CODE_GIT_PRESERVE_ASKPASS=1` in the server's environment (for the background service, in [`service.env`](./background-service.md#configure-the-service-environment)).
- **Fork PR badge missing**: Set upstream with `git branch --set-upstream-to=<remote>/<branch>`.
