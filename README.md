# `octoforge-mcp`

A secure, idempotent **Model Context Protocol (MCP)** server over `stdio` written in TypeScript for operating GitHub repositories, Pull Requests, GitHub Actions CI/CD, and resumable blueprint-based project provisioning.

---

## Purpose & Scope

`octoforge-mcp` exposes **exactly 15 focused tools** organized into 5 functional categories to automate GitHub engineering workflows safely, predictably, and idempotently.

### Explicitly Out of Scope
- Force-pushing, manual branch deletion outside PR merge, or reading arbitrary single repository files.
- Commenting on, approving, or requesting changes on Pull Requests.
- Triggering manual workflows (`workflow_dispatch`). Only re-running failed or cancelled jobs is permitted.

---

## Requirements

- **Node.js** 20+ (includes `npx`, ESM `"type": "module"`).
- Your own **GitHub Fine-grained Personal Access Token (PAT)**.

### Creating Your GitHub Fine-grained PAT

1. Open **[GitHub → New Fine-grained Personal Access Token](https://github.com/settings/personal-access-tokens/new)** *(or go to GitHub `Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token`)*.
2. Set **Resource owner** to your GitHub username or organization.
3. Under **Repository access**, select **All repositories** *(required if you plan to create new repositories via Blueprints; choose "Only select repositories" if you only want to operate existing repos)*.
4. Under **Permissions → Repository permissions**, add and set these 6 permissions to **`Read and write`** *(note: GitHub defaults newly added permissions to `Read-only` — make sure to switch each one to `Read and write`)*:
   - **Actions:** `Read and write` *(workflow runs, job logs, re-run failed jobs)*
   - **Administration:** `Read and write` *(repository creation, collaborators, branch protection)*
   - **Contents:** `Read and write` *(base files and deleting source branches after merge)*
   - **Issues:** `Read and write` *(issues, labels, milestones)*
   - **Pull requests:** `Read and write` *(create, inspect, and merge PRs)*
   - **Variables:** `Read and write` *(GitHub Actions repository variables)*
   - **Metadata:** `Read-only` *(selected automatically)*
5. Click **Generate token** and copy the `github_pat_...` token (it is only shown once).

---

## Installation in Any MCP Agent (No Repo Clone Required)

> **Important:** Running `npm install octoforge-mcp` only downloads the package into `node_modules/` — it does **not** register the server in your AI agent. Use the built-in installer below (or your agent's native command), then restart or open a new session so the agent loads the 15 tools.

### Quick Auto-Install (Single Universal Command)

Install directly into one agent, multiple agents, or **all detected agents** on your machine using your own GitHub username/org. When run interactively, `GITHUB_TOKEN` is prompted securely with hidden input (not saved to shell history) and stored strictly locally in your agent's configuration:

```bash
# Auto-detect and install in all supported agents on your machine
npx -y octoforge-mcp@latest install --all --owner your-github-user

# Or target specific agents
npx -y octoforge-mcp@latest install codex --owner your-github-user
npx -y octoforge-mcp@latest install claude-code antigravity vscode --owner your-github-user
npx -y octoforge-mcp@latest install claude-desktop cursor windsurf --owner your-github-user

# Preview without making changes (token is always redacted)
npx -y octoforge-mcp@latest install --all --dry-run
```

Supported agent names: `codex`, `claude-code` (`claude`), `antigravity` (`agy`), `vscode` (`code`), `claude-desktop`, `cursor`, `windsurf`.

> For JSON-configured desktop apps (`claude-desktop`, `cursor`, `windsurf`), the installer performs an atomic merge that preserves existing MCP servers and sets `0600` permissions on POSIX systems.

After installing, restart your agent (or open a new session) and test with a prompt such as:
> *"Use `github_get_repo_context` on my repository `my-repo`."*

---

### Manual / Native Per-Agent Commands

#### OpenAI Codex CLI

```bash
codex mcp add octoforge-mcp \
  --env GITHUB_TOKEN=github_pat_... \
  --env GITHUB_OWNER=your-user-or-org \
  -- npx -y octoforge-mcp
```

Verify with `codex mcp list` and start a new Codex session.

#### Claude Code

```bash
claude mcp add octoforge-mcp -s user \
  -e GITHUB_TOKEN=github_pat_... \
  -e GITHUB_OWNER=your-user-or-org \
  -- npx -y octoforge-mcp
```

*(Use `-s local` instead of `-s user` to register only for the current project.)*

#### Google Antigravity (`agy` CLI)

```bash
agy mcp add \
  --env GITHUB_TOKEN=github_pat_... \
  --env GITHUB_OWNER=your-user-or-org \
  octoforge-mcp -- npx -y octoforge-mcp
```

#### VS Code / GitHub Copilot

```bash
code --add-mcp '{"name":"octoforge-mcp","command":"npx","args":["-y","octoforge-mcp"],"env":{"GITHUB_TOKEN":"github_pat_...","GITHUB_OWNER":"your-user-or-org"}}'
```

#### Claude Desktop, Cursor, and Windsurf (JSON Config)

Add the following entry to your agent's MCP configuration file, then restart the app:

- **Claude Desktop:**
  - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
  - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
  - Linux: `~/.config/Claude/claude_desktop_config.json`
- **Cursor:** `~/.cursor/mcp.json` *(global)* or `.cursor/mcp.json` *(project — do not commit tokens)*
- **Windsurf:** `~/.codeium/windsurf/mcp_config.json`

```json
{
  "mcpServers": {
    "octoforge-mcp": {
      "command": "npx",
      "args": ["-y", "octoforge-mcp"],
      "env": {
        "GITHUB_TOKEN": "github_pat_...",
        "GITHUB_OWNER": "your-user-or-org"
      }
    }
  }
}
```

### Global CLI Install (Optional)

If you prefer not to use `npx`, install globally once:

```bash
npm install -g octoforge-mcp
```

Then replace `"command": "npx", "args": ["-y", "octoforge-mcp"]` with `"command": "octoforge-mcp"`.

### Directly from GitHub (Without npm)

If you want to run the server directly from GitHub instead of the npm registry, use `github:AldairBL/octoforge-mcp-server` as the `npx` target:

```bash
# OpenAI Codex CLI
codex mcp add octoforge-mcp \
  --env GITHUB_TOKEN=github_pat_... \
  --env GITHUB_OWNER=your-github-user \
  -- npx -y github:AldairBL/octoforge-mcp-server

# Claude Code
claude mcp add octoforge-mcp -s user \
  -e GITHUB_TOKEN=github_pat_... \
  -e GITHUB_OWNER=your-github-user \
  -- npx -y github:AldairBL/octoforge-mcp-server

# Google Antigravity
agy mcp add \
  --env GITHUB_TOKEN=github_pat_... \
  --env GITHUB_OWNER=your-github-user \
  octoforge-mcp -- npx -y github:AldairBL/octoforge-mcp-server
```

For JSON-configured agents (Claude Desktop, Cursor, Windsurf), replace `"args": ["-y", "octoforge-mcp"]` with `"args": ["-y", "github:AldairBL/octoforge-mcp-server"]`.

> **Note:** Running directly from GitHub is slower on first start because `npm` fetches the repository and compiles TypeScript via `prepare`. For daily use, installing from npm (`npx -y octoforge-mcp`) is faster since it ships precompiled JavaScript.

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `GITHUB_TOKEN` | Yes | — | GitHub Fine-grained PAT. If missing, the server writes an error to `stderr` and exits with code `1`. |
| `GITHUB_OWNER` | No* | — | Default GitHub user or organization. Required if `owner` is not passed on each tool call. |
| `RUNS_DIR` | No | `~/.octoforge-mcp/runs` | Local directory used for atomic JSON persistence of blueprint runs (`{run_id}.json`). |

---

## Local Development

```bash
# Install dependencies
npm install

# Run directly from TypeScript
GITHUB_TOKEN=ghp_... GITHUB_OWNER=your-user npm run dev

# Build and run compiled JS binary
npm run build
GITHUB_TOKEN=ghp_... GITHUB_OWNER=your-user npm start

# Verification
npm run typecheck  # tsc --noEmit
npm test           # Test suite (tests/mcp.test.ts)
```

---

## Tool Reference (15 Tools)

All tools accepting `owner` treat it as optional and fall back to `GITHUB_OWNER`. All tools return structured JSON in `content[0].text`, except `github_get_job_log` which returns tailed plain text.

### 1. Pull Requests (`src/tools/pullRequests.ts`)

| Tool | Parameters | Behavior & Output |
| :--- | :--- | :--- |
| `github_create_pull_request` | `repo`, `owner?`, `source_branch`, `target_branch`, `title`, `body?` | Creates a PR and returns `number`, `url`, `state`, `head`, and `base`. |
| `github_get_pull_request` | `repo`, `owner?`, `pull_number` | Combines PR metadata (`state`, `mergeable`, `mergeable_state`) with CI `checks` (`name`, `status`, `conclusion`) for `head.sha`. |
| `github_merge_pull_request` | `repo`, `owner?`, `pull_number`, `merge_method?` (`merge\|squash\|rebase`, default `merge`), `delete_source_branch?` (default `false`) | Merges the PR and, when `merged === true` and `delete_source_branch === true`, deletes `heads/<branch>` (skipping external forks). |

### 2. GitHub Actions CI/CD (`src/tools/actions.ts`)

| Tool | Parameters | Behavior & Output |
| :--- | :--- | :--- |
| `github_list_workflow_runs` | `repo`, `owner?`, `branch?`, `status?`, `per_page?` (default `10`, max `100`) | Lists workflow runs with `id`, `name`, `status`, `conclusion`, `branch`, `url`, and `created_at`. |
| `github_get_workflow_run_detail` | `repo`, `owner?`, `run_id` | Lists jobs for a workflow run along with detailed `steps[]` (`number`, `name`, `status`, `conclusion`, timestamps). |
| `github_get_job_log` | `repo`, `owner?`, `job_id`, `tail_lines?` (default `100`, max `5000`) | Downloads job logs as UTF-8 and returns the last `tail_lines` lines in plain text. |
| `github_rerun_failed_jobs` | `repo`, `owner?`, `run_id` | Re-runs only failed or cancelled jobs in the workflow run. |

### 3. Repository Context (`src/tools/repoContext.ts`)

| Tool | Parameters | Behavior & Output |
| :--- | :--- | :--- |
| `github_list_repositories` | `owner?`, `visibility?` (`all\|public\|private`, default `all`), `sort?` (`updated\|created\|pushed\|full_name`, default `updated`), `per_page?` (default `30`, max `100`), `page?` (default `1`) | Lists repositories for the authenticated user (including private) or a specific user/org with URLs, visibility, `default_branch`, language, and timestamps. |
| `github_get_repo_context` | `repo`, `owner?`, `include_issues?` (default `true`), `issue_limit?` (default `20`, max `100`) | Returns repository metadata (`full_name`, `html_url`, `clone_url`, `ssh_url`, `default_branch`) and optionally open issues (filtering out Pull Requests). |

### 4. Provisioning / Blueprints (`src/tools/blueprints.ts`)

| Tool | Parameters | Behavior & Output |
| :--- | :--- | :--- |
| `github_validate_blueprint` | `blueprint` | Validates the object against `BlueprintSchema` (Zod) and consistency rules (duplicates, missing label/milestone references, warnings). Returns `{ valid, errors[], warnings[] }`. |
| `github_provision_project` | `blueprint`, `owner?`, `run_id?` | Idempotently executes all 8 steps in strict order and atomically persists progress after each step in `RUNS_DIR/{run_id}.json`. |
| `github_get_provision_status` | `run_id?`, `repo?` | Reads overall status, per-step statuses, and evidence/errors by `run_id` or the latest run for `repo`. |
| `github_retry_provision_step` | `run_id`, `step_name` | Loads `RUNS_DIR/{run_id}.json`, validates `step_name` is `failed` or `pending`, re-executes it idempotently, and updates the state file. |

### 5. Remote Branches & Commits (`src/tools/gitOps.ts`)

| Tool | Parameters | Behavior & Output |
| :--- | :--- | :--- |
| `github_create_branch` | `repo`, `owner?`, `branch`, `from_branch?` | Creates a new remote branch from `from_branch` (defaults to the repo's `default_branch`) via the GitHub Git Data API. |
| `github_commit_files` | `repo`, `owner?`, `branch`, `message`, `files[]` (`{ path, content?, encoding?, delete? }`), `allow_default_branch?` (default `false`), `create_branch_if_missing?` (default `false`), `from_branch?` | Creates an atomic multi-file commit (add, update, and/or delete files) and updates the remote branch directly via GitHub API (`force: false`, no local git clone or SSH needed). Blocks direct commits to `default_branch` unless `allow_default_branch: true`. |

---

## Blueprint Provisioning

### Strict Idempotent Execution Order

1. **`create_repo`**: If the repository exists (`200`), marks `completed` with `{ reused: true }`; on `404`, creates it under the authenticated user or organization (`createForAuthenticatedUser` / `createInOrg`).
2. **`collaborators`**: Adds or updates collaborators with `pull`, `push`, or `admin` permission.
3. **`labels`**: Creates missing labels or updates color/description when changed.
4. **`milestones`**: Creates missing milestones matched by `title` (across both open and closed milestones).
5. **`issues`**: Creates missing issues matched by `title` (excluding PRs and resolving milestone titles to numbers).
6. **`base_files`**: Checks existence with `getContent`; creates only missing files (`404`) without overwriting existing ones. Executed before `branch_protection` to guarantee the branch exists and avoid `404`/`409`/`422` errors on protected branches.
7. **`branch_protection`**: Applies `updateBranchProtection` to the configured branch(es).
8. **`variables`**: Creates or updates GitHub Actions repository variables (`createRepoVariable` / `updateRepoVariable`).

### Failure & Resume Policy
- Provisioning uses a **fail-fast** policy: on the first failed step, execution stops, records the error in `RUNS_DIR/{run_id}.json`, and leaves subsequent steps in `pending`.
- Once resolved, call `github_retry_provision_step` for the failed step or resume remaining pending steps by calling `github_provision_project` with the same `run_id`.

### Example Blueprint

```json
{
  "repo": {
    "name": "my-service",
    "description": "Backend service bootstrapped via blueprint",
    "private": true,
    "auto_init": true,
    "has_issues": true
  },
  "collaborators": [
    { "username": "dev-teammate", "permission": "push" }
  ],
  "labels": [
    { "name": "bug", "color": "d73a4a", "description": "Reported bug" },
    { "name": "feature", "color": "0e8a16", "description": "New feature" }
  ],
  "milestones": [
    { "title": "MVP", "description": "First milestone", "state": "open" }
  ],
  "issues": [
    {
      "title": "Set up CI pipeline",
      "body": "Add lint and test workflow",
      "labels": ["feature"],
      "milestone": "MVP"
    }
  ],
  "base_files": [
    {
      "path": ".editorconfig",
      "content": "root = true\n\n[*]\nindent_style = space\nindent_size = 2\n",
      "message": "chore: add .editorconfig"
    }
  ],
  "branch_protection": {
    "branch": "main",
    "enforce_admins": false,
    "required_status_checks": {
      "strict": true,
      "contexts": ["ci"]
    },
    "required_pull_request_reviews": {
      "dismiss_stale_reviews": true,
      "required_approving_review_count": 1
    },
    "restrictions": null
  },
  "variables": [
    { "name": "APP_ENV", "value": "staging" }
  ]
}
```

---

## Project Architecture

```text
.
├── package.json
├── tsconfig.json
├── LICENSE
├── README.md
├── .github/
│   └── workflows/
│       ├── ci.yml              # Typecheck, tests, and build on Node 20/22/24
│       └── publish.yml         # Automated npm publish on v* tags
├── docs/
│   └── SDD.md                  # Software Design Document
├── src/
│   ├── index.ts                # CLI entrypoint: env validation, tool registration, stdio transport
│   ├── install.ts              # Universal one-command MCP installer for AI agents
│   ├── helpers.ts              # Owner resolution, response formatting, error extraction
│   ├── state.ts                # Atomic JSON state persistence in RUNS_DIR/{run_id}.json
│   ├── schemas/
│   │   └── blueprint.ts        # Zod BlueprintSchema and consistency validator
│   └── tools/
│       ├── pullRequests.ts     # Category 1 (3 tools)
│       ├── actions.ts          # Category 2 (4 tools)
│       ├── repoContext.ts      # Category 3 (2 tools)
│       ├── blueprints.ts       # Category 4 (4 tools)
│       └── gitOps.ts           # Category 5 (2 tools)
└── tests/
    ├── mcp.test.ts             # Unit and MCP server integration tests
    └── install.test.ts         # Installer CLI unit tests
```

---

## Operational & Error Handling Guarantees

- **Clean `stdio` transport**: Zero `console.log()` calls exist in server code; all diagnostic output goes exclusively to `console.error()`.
- **Crash-free error responses**: All Octokit and validation errors are caught and returned as `{ isError: true, content: [{ type: "text", text: "{\"error\": ..., \"status\": ...}" }] }` without terminating the MCP server process.

---

## License

[MIT](./LICENSE)
