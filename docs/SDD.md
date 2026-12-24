# SDD: `octoforge-mcp` — GitHub MCP Server

## 1. Objective & Scope

Build a **Model Context Protocol (MCP)** server over `stdio` transport in TypeScript that exposes **exactly 15 tools** grouped into 5 functional categories to operate GitHub repositories, Pull Requests, GitHub Actions, remote Git branches/commits (via GitHub Git Data API), and idempotent Blueprint-driven project provisioning.

### Out of Scope (Explicitly Prohibited)

* Force-pushing, manual branch deletion outside PR merge, or arbitrary file reads.
* Commenting on, requesting changes on, or approving Pull Requests.
* Triggering new manual workflows (`workflow_dispatch`). Only re-running failed or cancelled jobs is allowed.

---

## 2. Tech Stack & Dependencies

* **Runtime:** Node.js 20+ (ESM, `"type": "module"`) + TypeScript (`tsx` for development, compiled `dist/index.js` CLI binary for distribution).
* **Dependencies:** `@modelcontextprotocol/sdk`, `@octokit/rest`, `zod`.
* **DevDependencies:** `typescript`, `@types/node`, `tsx`.
* **Authentication & Configuration (`process.env`):**
  * `GITHUB_TOKEN` *(required)*: Fine-grained PAT with read/write permissions on `Pull requests`, `Actions`, `Issues`, `Administration`, `Variables`/`Secrets`, and `Contents`.
  * `GITHUB_OWNER` *(optional default; required if omitted per tool call)*: Default GitHub user or organization.
  * `RUNS_DIR` *(optional, default `~/.octoforge-mcp/runs`)*: Local directory for Blueprint run state persistence.

---

## 3. File Architecture

```text
octoforge-mcp/
├── package.json
├── tsconfig.json
├── .gitignore                 # node_modules/, runs/, .env, dist/
├── LICENSE
├── README.md
├── docs/
│   └── SDD.md
└── src/
    ├── index.ts               # Initializes McpServer, validates env, registers all 4 categories, connects StdioServerTransport
    ├── helpers.ts             # Shared owner resolution, response formatting, and Octokit error helpers
    ├── state.ts               # Atomic JSON persistence in RUNS_DIR/{run_id}.json
    ├── schemas/
    │   └── blueprint.ts       # Zod schema, types, and consistency validation for Blueprints
    └── tools/
        ├── pullRequests.ts    # Category 1 (3 tools)
        ├── actions.ts         # Category 2 (4 tools)
        ├── repoContext.ts     # Category 3 (2 tools)
        ├── blueprints.ts      # Category 4 (4 tools)
        └── gitOps.ts          # Category 5 (2 tools)
```

---

## 4. Tool Contract (15 Tools)

All `owner` parameters are optional and fall back to `process.env.GITHUB_OWNER`. All tool responses are returned as `{ content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] }` (except `github_get_job_log`, which returns plain text).

### Category 1: Pull Requests (`src/tools/pullRequests.ts`)

| Tool | Inputs (Zod) | Behavior & Output |
| :--- | :--- | :--- |
| `github_create_pull_request` | `repo`, `owner?`, `source_branch`, `target_branch`, `title`, `body?` | `POST /repos/{owner}/{repo}/pulls`. Returns `number`, `url`, `state`, `head`, `base`. |
| `github_get_pull_request` | `repo`, `owner?`, `pull_number` | Combines `pulls.get` + `checks.listForRef` (with `pr.head.sha`). Returns `state`, `mergeable`, `mergeable_state`, and `checks[]` (`name`, `status`, `conclusion`). |
| `github_merge_pull_request` | `repo`, `owner?`, `pull_number`, `merge_method` (`merge\|squash\|rebase`, default `merge`), `delete_source_branch` (default `false`) | Calls `pulls.merge`. If `merged === true` and `delete_source_branch === true`, deletes `heads/${pr.head.ref}` via `git.deleteRef` (skipping external forks). |

### Category 2: Actions CI/CD (`src/tools/actions.ts`)

| Tool | Inputs (Zod) | Behavior & Output |
| :--- | :--- | :--- |
| `github_list_workflow_runs` | `repo`, `owner?`, `branch?`, `status?`, `per_page` (default `10`) | `actions.listWorkflowRunsForRepo`. Returns `id`, `name`, `status`, `conclusion`, `branch`, `url`, `created_at`. |
| `github_get_workflow_run_detail` | `repo`, `owner?`, `run_id` | `actions.listJobsForWorkflowRun`. Returns jobs with `id`, `name`, `status`, `conclusion`, `started_at`, `completed_at`, and `steps[]`. |
| `github_get_job_log` | `repo`, `owner?`, `job_id`, `tail_lines` (default `100`) | `actions.downloadJobLogsForWorkflowRun`. Converts payload to UTF-8, trims to the last `tail_lines` lines, and returns plain text. |
| `github_rerun_failed_jobs` | `repo`, `owner?`, `run_id` | `actions.reRunWorkflowFailedJobs`. Returns `{ run_id, status: "rerun_triggered" }`. |

### Category 3: Repository Context (`src/tools/repoContext.ts`)

| Tool | Inputs (Zod) | Behavior & Output |
| :--- | :--- | :--- |
| `github_list_repositories` | `owner?`, `visibility?` (`all\|public\|private`), `sort?` (`updated\|created\|pushed\|full_name`), `per_page` (default `30`), `page` (default `1`) | Lists repositories for the authenticated user (including private) or a specific user/org. Returns repository summaries with URLs, visibility, `default_branch`, and timestamps. |
| `github_get_repo_context` | `repo`, `owner?`, `include_issues` (default `true`), `issue_limit` (default `20`) | `repos.get` + optionally `issues.listForRepo` (`state: "open"`), filtering `!i.pull_request`. Returns URLs (`html_url`, `clone_url`, `ssh_url`), `default_branch`, and `open_issues[]`. |

### Category 4: Provisioning / Blueprints (`src/tools/blueprints.ts`)

| Tool | Inputs (Zod) | Behavior & Output |
| :--- | :--- | :--- |
| `github_validate_blueprint` | `blueprint` (object) | Validates with `BlueprintSchema` (Zod) + consistency rules (e.g., labels/milestones referenced in issues must exist, no duplicate names). Returns `{ valid, errors[], warnings[] }`. |
| `github_provision_project` | `blueprint` (object), `owner?`, `run_id?` | **Idempotently** executes all steps in strict order and persists progress after each step in `RUNS_DIR/{run_id}.json`. |
| `github_get_provision_status` | `run_id?`, `repo?` | Reads state from `RUNS_DIR` by `run_id` or the latest run associated with `repo`. Returns overall status, step table, and evidence/errors. |
| `github_retry_provision_step` | `run_id`, `step_name` | Loads blueprint and state from `RUNS_DIR/{run_id}.json`, verifies `step_name` is `failed` (or `pending`), re-executes it idempotently, and updates the state file. |

### Category 5: Remote Branches & Commits (`src/tools/gitOps.ts`)

| Tool | Inputs (Zod) | Behavior & Output |
| :--- | :--- | :--- |
| `github_create_branch` | `repo`, `owner?`, `branch`, `from_branch?` | Resolves `from_branch` (defaults to repo `default_branch`), reads its ref SHA via `git.getRef`, and creates `refs/heads/{branch}` via `git.createRef`. |
| `github_commit_files` | `repo`, `owner?`, `branch`, `message`, `files[]` (`{ path, content?, encoding?, delete? }`), `allow_default_branch` (default `false`), `create_branch_if_missing` (default `false`), `from_branch?` | Atomic multi-file commit via GitHub Git Data API (`createBlob` → `createTree` → `createCommit` → `updateRef`/`createRef` with `force: false`). Blocks direct commits to `default_branch` unless `allow_default_branch: true`. |

---

## 5. Blueprint Step Order & Idempotency

State persisted in `RUNS_DIR/{run_id}.json` contains `{ run_id, repo, owner, created_at, updated_at, blueprint, steps: Record<StepName, { status: "pending"|"completed"|"failed", error?: string, evidence?: unknown }> }`.

Steps in strict order:

1. `create_repo`: If `repos.get` returns `404`, create the repository (`createForAuthenticatedUser` or `createInOrg`); if it already exists (`200`), mark `completed` with `evidence: { reused: true }`.
2. `collaborators`: Add collaborators with their configured permission (`pull|push|admin`).
3. `labels`: List existing labels; create only missing ones or update color/description if changed.
4. `milestones`: List existing milestones (`state: "all"`); create only missing ones matched by `title`.
5. `issues`: List existing issues (`state: "all"`, excluding PRs); create only if none exists with the same `title`.
6. `base_files`: For each base file, call `getContent`; if `404`, create it with `createOrUpdateFileContents` (if it already exists, skip without overwriting). *(Executed before `branch_protection` so the target branch exists and commits are not blocked by protection rules).*
7. `branch_protection`: Apply `repos.updateBranchProtection` to the configured branch(es).
8. `variables`: Create or update Actions repository variables (`createRepoVariable` / `updateRepoVariable`).

> **Failure policy:** Execution stops on the first failed step (fail-fast), leaving subsequent steps in `pending` so they can be retried via `github_retry_provision_step` or resumed via `github_provision_project`.

---

## 6. Implementation & Error Handling Rules

* If `GITHUB_TOKEN` is missing, write the error to `console.error` (never `stdout`, which is reserved for MCP `stdio`) and exit with code `1`.
* Catch Octokit errors and return `{ isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, status }) }] }` without crashing the server process.
* No `console.log()` calls are permitted in server code; all diagnostic logging must use `console.error()`.

---

## 7. Acceptance Criteria

1. `npx tsc --noEmit` passes with zero errors.
2. The server boots via `npx tsx src/index.ts` (and via compiled CLI `dist/index.js`) and exposes exactly the 15 declared tools.
3. Every step of `github_provision_project` can run twice in a row against the same repository without duplicating labels, milestones, issues, files, or variables, and without failing.
