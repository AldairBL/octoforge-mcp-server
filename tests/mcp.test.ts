import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Octokit } from "@octokit/rest";
import { createGitHubMcpServer } from "../src/index.js";

const EXPECTED_TOOLS = [
  "github_create_pull_request",
  "github_get_pull_request",
  "github_merge_pull_request",
  "github_list_workflow_runs",
  "github_get_workflow_run_detail",
  "github_get_job_log",
  "github_rerun_failed_jobs",
  "github_list_repositories",
  "github_get_repo_context",
  "github_validate_blueprint",
  "github_provision_project",
  "github_get_provision_status",
  "github_retry_provision_step",
  "github_create_branch",
  "github_commit_files",
].sort();

const EXPECTED_TOOL_ANNOTATIONS: Record<
  string,
  {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  }
> = {
  github_create_pull_request: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  github_get_pull_request: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_merge_pull_request: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  github_list_workflow_runs: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_get_workflow_run_detail: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_get_job_log: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_rerun_failed_jobs: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  github_list_repositories: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_get_repo_context: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_validate_blueprint: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  github_provision_project: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_get_provision_status: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  github_retry_provision_step: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  github_create_branch: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  github_commit_files: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface MockGitHubState {
  authUser: string;
  orgs: Set<string>;
  repos: Map<
    string,
    {
      full_name: string;
      description: string | null;
      private: boolean;
      html_url: string;
      clone_url: string;
      ssh_url: string;
      default_branch: string;
      collaborators: Map<string, string>;
      labels: Map<string, { name: string; color: string; description: string | null }>;
      milestones: Array<{ number: number; title: string; state: string }>;
      issues: Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        labels: Array<{ name: string }>;
        assignees: Array<{ login: string }>;
        created_at: string;
        milestone?: number;
        pull_request?: Record<string, unknown>;
      }>;
      files: Map<string, { content: string; sha: string }>;
      protectedBranches: Map<string, unknown>;
      variables: Map<string, { name: string; value: string }>;
      deletedRefs: string[];
      refs?: Map<string, string>;
      lastTreeEntries?: Array<{ path: string; sha: string | null }>;
    }
  >;
  failOnceOnStep?: string;
}

function createMockOctokit(state: MockGitHubState): Octokit {
  const getRepoOrThrow = (owner: string, repo: string) => {
    const key = `${owner}/${repo}`;
    const found = state.repos.get(key);
    if (!found) throw new HttpError(404, "Not Found");
    return found;
  };

  const maybeFailOnce = (tag: string) => {
    if (state.failOnceOnStep === tag) {
      state.failOnceOnStep = undefined;
      throw new HttpError(500, `Injected transient failure on ${tag}`);
    }
  };

  const mock = {
    users: {
      getAuthenticated: async () => ({ data: { login: state.authUser } }),
      getByUsername: async ({ username }: { username: string }) => ({
        data: {
          login: username,
          type: state.orgs.has(username) ? "Organization" : "User",
        },
      }),
    },
    repos: {
      get: async ({ owner, repo }: { owner: string; repo: string }) => {
        const r = getRepoOrThrow(owner, repo);
        return { data: r };
      },
      listForAuthenticatedUser: async ({
        visibility = "all",
      }: {
        visibility?: string;
      }) => {
        const prefix = `${state.authUser}/`;
        const items = Array.from(state.repos.values())
          .filter((r) => r.full_name.startsWith(prefix))
          .filter((r) => {
            if (visibility === "public") return !r.private;
            if (visibility === "private") return r.private;
            return true;
          })
          .map((r) => ({ ...r, name: r.full_name.split("/")[1] ?? r.full_name }));
        return { data: items };
      },
      listForOrg: async ({
        org,
        type = "all",
      }: {
        org: string;
        type?: string;
      }) => {
        const prefix = `${org}/`;
        const items = Array.from(state.repos.values())
          .filter((r) => r.full_name.startsWith(prefix))
          .filter((r) => {
            if (type === "public") return !r.private;
            if (type === "private") return r.private;
            return true;
          })
          .map((r) => ({ ...r, name: r.full_name.split("/")[1] ?? r.full_name }));
        return { data: items };
      },
      listForUser: async ({ username }: { username: string }) => {
        const prefix = `${username}/`;
        const items = Array.from(state.repos.values())
          .filter((r) => r.full_name.startsWith(prefix))
          .map((r) => ({ ...r, name: r.full_name.split("/")[1] ?? r.full_name }));
        return { data: items };
      },
      createForAuthenticatedUser: async (params: {
        name: string;
        description?: string;
        private?: boolean;
      }) => {
        const owner = state.authUser;
        const full = `${owner}/${params.name}`;
        const repoObj = {
          full_name: full,
          description: params.description ?? null,
          private: params.private ?? true,
          html_url: `https://github.com/${full}`,
          clone_url: `https://github.com/${full}.git`,
          ssh_url: `git@github.com:${full}.git`,
          default_branch: "main",
          collaborators: new Map(),
          labels: new Map(),
          milestones: [],
          issues: [],
          files: new Map(),
          protectedBranches: new Map(),
          variables: new Map(),
          deletedRefs: [],
        };
        state.repos.set(full, repoObj);
        return { data: repoObj };
      },
      createInOrg: async (params: {
        org: string;
        name: string;
        description?: string;
        private?: boolean;
      }) => {
        const full = `${params.org}/${params.name}`;
        const repoObj = {
          full_name: full,
          description: params.description ?? null,
          private: params.private ?? true,
          html_url: `https://github.com/${full}`,
          clone_url: `https://github.com/${full}.git`,
          ssh_url: `git@github.com:${full}.git`,
          default_branch: "main",
          collaborators: new Map(),
          labels: new Map(),
          milestones: [],
          issues: [],
          files: new Map(),
          protectedBranches: new Map(),
          variables: new Map(),
          deletedRefs: [],
        };
        state.repos.set(full, repoObj);
        return { data: repoObj };
      },
      addCollaborator: async ({
        owner,
        repo,
        username,
        permission,
      }: {
        owner: string;
        repo: string;
        username: string;
        permission: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const existed = r.collaborators.has(username);
        r.collaborators.set(username, permission);
        return { status: existed ? 204 : 201, data: {} };
      },
      getContent: async ({
        owner,
        repo,
        path: filePath,
      }: {
        owner: string;
        repo: string;
        path: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const f = r.files.get(filePath);
        if (!f) throw new HttpError(404, "Not Found");
        return { data: { path: filePath, sha: f.sha } };
      },
      createOrUpdateFileContents: async ({
        owner,
        repo,
        path: filePath,
        content,
      }: {
        owner: string;
        repo: string;
        path: string;
        content: string;
      }) => {
        maybeFailOnce("base_files");
        const r = getRepoOrThrow(owner, repo);
        const sha = `sha-${filePath}`;
        r.files.set(filePath, { content, sha });
        return { data: { content: { sha } } };
      },
      updateBranchProtection: async (params: {
        owner: string;
        repo: string;
        branch: string;
      }) => {
        maybeFailOnce("branch_protection");
        const r = getRepoOrThrow(params.owner, params.repo);
        r.protectedBranches.set(params.branch, params);
        return { data: {} };
      },
    },
    issues: {
      listLabelsForRepo: async ({
        owner,
        repo,
        page = 1,
      }: {
        owner: string;
        repo: string;
        page?: number;
      }) => {
        if (page > 1) return { data: [] };
        const r = getRepoOrThrow(owner, repo);
        return { data: Array.from(r.labels.values()) };
      },
      createLabel: async ({
        owner,
        repo,
        name,
        color,
        description,
      }: {
        owner: string;
        repo: string;
        name: string;
        color: string;
        description?: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        r.labels.set(name.toLowerCase(), {
          name,
          color,
          description: description ?? null,
        });
        return { data: { name, color, description } };
      },
      updateLabel: async ({
        owner,
        repo,
        name,
        new_name,
        color,
        description,
      }: {
        owner: string;
        repo: string;
        name: string;
        new_name?: string;
        color?: string;
        description?: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const finalName = new_name ?? name;
        r.labels.delete(name.toLowerCase());
        r.labels.set(finalName.toLowerCase(), {
          name: finalName,
          color: color ?? "ffffff",
          description: description ?? null,
        });
        return { data: { name: finalName, color, description } };
      },
      listMilestones: async ({
        owner,
        repo,
        page = 1,
      }: {
        owner: string;
        repo: string;
        page?: number;
      }) => {
        if (page > 1) return { data: [] };
        const r = getRepoOrThrow(owner, repo);
        return { data: [...r.milestones] };
      },
      createMilestone: async ({
        owner,
        repo,
        title,
        state: msState = "open",
      }: {
        owner: string;
        repo: string;
        title: string;
        state?: string;
      }) => {
        maybeFailOnce("milestones");
        const r = getRepoOrThrow(owner, repo);
        const number = r.milestones.length + 1;
        const created = { number, title, state: msState };
        r.milestones.push(created);
        return { data: created };
      },
      listForRepo: async ({
        owner,
        repo,
        page = 1,
      }: {
        owner: string;
        repo: string;
        page?: number;
      }) => {
        if (page > 1) return { data: [] };
        const r = getRepoOrThrow(owner, repo);
        return { data: [...r.issues] };
      },
      create: async ({
        owner,
        repo,
        title,
        labels = [],
        assignees = [],
        milestone,
      }: {
        owner: string;
        repo: string;
        title: string;
        labels?: string[];
        assignees?: string[];
        milestone?: number;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const number = r.issues.length + 1;
        const created = {
          number,
          title,
          state: "open",
          html_url: `https://github.com/${owner}/${repo}/issues/${number}`,
          labels: labels.map((name) => ({ name })),
          assignees: assignees.map((login) => ({ login })),
          created_at: "2026-01-01T00:00:00Z",
          milestone,
        };
        r.issues.push(created);
        return { data: created };
      },
    },
    actions: {
      listRepoVariables: async ({
        owner,
        repo,
        page = 1,
      }: {
        owner: string;
        repo: string;
        page?: number;
      }) => {
        if (page > 1) return { data: { variables: [] } };
        const r = getRepoOrThrow(owner, repo);
        return { data: { variables: Array.from(r.variables.values()) } };
      },
      createRepoVariable: async ({
        owner,
        repo,
        name,
        value,
      }: {
        owner: string;
        repo: string;
        name: string;
        value: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        r.variables.set(name.toUpperCase(), { name: name.toUpperCase(), value });
        return { status: 201, data: {} };
      },
      updateRepoVariable: async ({
        owner,
        repo,
        name,
        value,
      }: {
        owner: string;
        repo: string;
        name: string;
        value: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        r.variables.set(name.toUpperCase(), { name: name.toUpperCase(), value });
        return { status: 204, data: {} };
      },
      listWorkflowRunsForRepo: async () => ({
        data: {
          total_count: 1,
          workflow_runs: [
            {
              id: 101,
              name: "CI",
              status: "completed",
              conclusion: "failure",
              head_branch: "main",
              html_url: "https://github.com/octocat/demo/actions/runs/101",
              created_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      }),
      listJobsForWorkflowRun: async () => ({
        data: {
          total_count: 1,
          jobs: [
            {
              id: 202,
              name: "test",
              status: "completed",
              conclusion: "failure",
              started_at: "2026-01-01T00:00:00Z",
              completed_at: "2026-01-01T00:01:00Z",
              steps: [
                {
                  number: 1,
                  name: "Run tests",
                  status: "completed",
                  conclusion: "failure",
                  started_at: "2026-01-01T00:00:10Z",
                  completed_at: "2026-01-01T00:01:00Z",
                },
              ],
            },
          ],
        },
      }),
      downloadJobLogsForWorkflowRun: async () => ({
        data: "line 1\nline 2\nline 3\nline 4\nline 5\n",
      }),
      reRunWorkflowFailedJobs: async () => ({ status: 201, data: {} }),
    },
    pulls: {
      create: async ({
        owner,
        repo,
        head,
        base,
      }: {
        owner: string;
        repo: string;
        head: string;
        base: string;
      }) => ({
        data: {
          number: 7,
          html_url: `https://github.com/${owner}/${repo}/pull/7`,
          state: "open",
          head: { ref: head },
          base: { ref: base },
        },
      }),
      get: async ({ owner, repo, pull_number }: { owner: string; repo: string; pull_number: number }) => ({
        data: {
          number: pull_number,
          html_url: `https://github.com/${owner}/${repo}/pull/${pull_number}`,
          title: "Feat: MCP",
          state: "open",
          mergeable: true,
          mergeable_state: "clean",
          head: {
            ref: "feat/mcp",
            sha: "abc123",
            repo: { full_name: `${owner}/${repo}` },
          },
          base: {
            ref: "main",
            repo: { full_name: `${owner}/${repo}` },
          },
        },
      }),
      merge: async () => ({
        data: {
          merged: true,
          sha: "merged-sha-1",
          message: "Pull Request successfully merged",
        },
      }),
    },
    checks: {
      listForRef: async () => ({
        data: {
          check_runs: [
            { name: "build", status: "completed", conclusion: "success" },
          ],
        },
      }),
    },
    git: {
      getRef: async ({
        owner,
        repo,
        ref,
      }: {
        owner: string;
        repo: string;
        ref: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const refs = r.refs ?? new Map([["heads/main", "base-commit-sha-1"]]);
        r.refs = refs;
        const sha = refs.get(ref);
        if (!sha) throw new HttpError(404, `Ref ${ref} not found`);
        return { data: { ref: `refs/${ref}`, object: { sha } } };
      },
      createRef: async ({
        owner,
        repo,
        ref,
        sha,
      }: {
        owner: string;
        repo: string;
        ref: string;
        sha: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const refs = r.refs ?? new Map([["heads/main", "base-commit-sha-1"]]);
        r.refs = refs;
        const normalized = ref.replace(/^refs\//, "");
        if (refs.has(normalized)) {
          throw new HttpError(422, "Reference already exists");
        }
        refs.set(normalized, sha);
        return { data: { ref, object: { sha } } };
      },
      updateRef: async ({
        owner,
        repo,
        ref,
        sha,
      }: {
        owner: string;
        repo: string;
        ref: string;
        sha: string;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        const refs = r.refs ?? new Map([["heads/main", "base-commit-sha-1"]]);
        r.refs = refs;
        refs.set(ref, sha);
        return { data: { ref: `refs/${ref}`, object: { sha } } };
      },
      getCommit: async ({ commit_sha }: { commit_sha: string }) => ({
        data: { sha: commit_sha, tree: { sha: `tree-of-${commit_sha}` } },
      }),
      createBlob: async ({ content }: { content: string }) => ({
        data: { sha: `blob-${Buffer.from(content).length}` },
      }),
      createTree: async ({
        owner,
        repo,
        tree,
      }: {
        owner: string;
        repo: string;
        tree: Array<{ path: string; sha: string | null }>;
      }) => {
        const r = getRepoOrThrow(owner, repo);
        r.lastTreeEntries = tree;
        return { data: { sha: "new-tree-sha-1" } };
      },
      createCommit: async ({
        owner,
        repo,
        message,
      }: {
        owner: string;
        repo: string;
        message: string;
      }) => ({
        data: {
          sha: `commit-${message.length}`,
          html_url: `https://github.com/${owner}/${repo}/commit/commit-${message.length}`,
        },
      }),
      deleteRef: async ({
        owner,
        repo,
        ref,
      }: {
        owner: string;
        repo: string;
        ref: string;
      }) => {
        const r = state.repos.get(`${owner}/${repo}`);
        r?.deletedRefs.push(ref);
        return { status: 204, data: {} };
      },
    },
  };

  return mock as unknown as Octokit;
}

async function setupClient(mockState: MockGitHubState, runsDir: string) {
  const octokit = createMockOctokit(mockState);
  const server = createGitHubMcpServer(octokit, {
    githubToken: "test-token",
    defaultOwner: "octocat",
    runsDir,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return { client, server };
}

function getText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content[0]?.text ?? "";
}

describe("octoforge-mcp server", () => {
  it("exposes exactly the 15 specified tools", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    try {
      const { client } = await setupClient(
        { authUser: "octocat", orgs: new Set(), repos: new Map() },
        runsDir
      );
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      assert.equal(names.length, 15);
      assert.deepEqual(names, EXPECTED_TOOLS);
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("declares all four required MCP ToolAnnotations hints on every tool", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    try {
      const { client } = await setupClient(
        { authUser: "octocat", orgs: new Set(), repos: new Map() },
        runsDir
      );
      const { tools } = await client.listTools();
      assert.equal(tools.length, 15);

      for (const tool of tools) {
        const expected = EXPECTED_TOOL_ANNOTATIONS[tool.name];
        assert.ok(expected, `Missing expected annotations entry for ${tool.name}`);
        assert.ok(tool.annotations, `Tool ${tool.name} must define annotations`);
        assert.equal(typeof tool.annotations.readOnlyHint, "boolean", `${tool.name}.readOnlyHint must be boolean`);
        assert.equal(typeof tool.annotations.destructiveHint, "boolean", `${tool.name}.destructiveHint must be boolean`);
        assert.equal(typeof tool.annotations.idempotentHint, "boolean", `${tool.name}.idempotentHint must be boolean`);
        assert.equal(typeof tool.annotations.openWorldHint, "boolean", `${tool.name}.openWorldHint must be boolean`);
        assert.deepEqual(
          {
            readOnlyHint: tool.annotations.readOnlyHint,
            destructiveHint: tool.annotations.destructiveHint,
            idempotentHint: tool.annotations.idempotentHint,
            openWorldHint: tool.annotations.openWorldHint,
          },
          expected,
          `Annotations mismatch for ${tool.name}`
        );
      }
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("validates blueprints and detects duplicate names and missing label/milestone refs", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    try {
      const { client } = await setupClient(
        { authUser: "octocat", orgs: new Set(), repos: new Map() },
        runsDir
      );
      const res = await client.callTool({
        name: "github_validate_blueprint",
        arguments: {
          blueprint: {
            repo: { name: "demo-repo", auto_init: false },
            labels: [
              { name: "bug", color: "#d73a4a" },
              { name: "BUG", color: "ffffff" },
            ],
            issues: [
              {
                title: "Initial task",
                labels: ["nonexistent"],
                milestone: "v1.0",
              },
            ],
            branch_protection: { branch: "main" },
          },
        },
      });
      const parsed = JSON.parse(getText(res));
      assert.equal(parsed.valid, false);
      assert.ok(parsed.errors.some((e: string) => e.includes("Duplicate label")));
      assert.ok(parsed.errors.some((e: string) => e.includes("undefined label")));
      assert.ok(parsed.errors.some((e: string) => e.includes("undefined milestone")));
      assert.ok(parsed.warnings.some((w: string) => w.includes("auto_init is false")));
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("provisions a project twice in a row idempotently without duplicating resources", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    const mockState: MockGitHubState = {
      authUser: "octocat",
      orgs: new Set(),
      repos: new Map(),
    };
    const blueprint = {
      repo: { name: "idempotent-app", description: "Test repo", private: true },
      collaborators: [{ username: "alice", permission: "push" }],
      labels: [
        { name: "bug", color: "#d73a4a", description: "Something isn't working" },
        { name: "feature", color: "0e8a16", description: "New feature" },
      ],
      milestones: [{ title: "MVP", description: "First release" }],
      issues: [
        {
          title: "Set up CI",
          body: "Configure GitHub Actions",
          labels: ["feature"],
          milestone: "MVP",
        },
      ],
      base_files: [
        { path: "README.md", content: "# Idempotent App\n" },
        { path: ".editorconfig", content: "root = true\n" },
      ],
      branch_protection: {
        branch: "main",
        enforce_admins: false,
        required_status_checks: { strict: true, contexts: ["ci"] },
      },
      variables: [{ name: "NODE_ENV", value: "production" }],
    };

    try {
      const { client } = await setupClient(mockState, runsDir);

      // Run 1
      const run1 = await client.callTool({
        name: "github_provision_project",
        arguments: { blueprint },
      });
      assert.notEqual(run1.isError, true);
      const data1 = JSON.parse(getText(run1));
      assert.equal(data1.overall_status, "completed");

      const repoState = mockState.repos.get("octocat/idempotent-app");
      assert.ok(repoState);
      assert.equal(repoState.labels.size, 2);
      assert.equal(repoState.milestones.length, 1);
      assert.equal(repoState.issues.length, 1);
      assert.equal(repoState.files.size, 2);
      assert.equal(repoState.protectedBranches.size, 1);
      assert.equal(repoState.variables.size, 1);

      // Run 2 (fresh run_id against same repo)
      const run2 = await client.callTool({
        name: "github_provision_project",
        arguments: { blueprint },
      });
      assert.notEqual(run2.isError, true);
      const data2 = JSON.parse(getText(run2));
      assert.equal(data2.overall_status, "completed");

      const createStep2 = data2.steps.find((s: { step: string }) => s.step === "create_repo");
      assert.equal(createStep2.evidence.reused, true);

      const baseFilesStep2 = data2.steps.find((s: { step: string }) => s.step === "base_files");
      assert.deepEqual(baseFilesStep2.evidence.skipped_existing, [
        "README.md",
        ".editorconfig",
      ]);

      // Verify zero duplicates after second run
      assert.equal(repoState.labels.size, 2);
      assert.equal(repoState.milestones.length, 1);
      assert.equal(repoState.issues.length, 1);
      assert.equal(repoState.files.size, 2);
      assert.equal(repoState.variables.size, 1);
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("stops on first failed step, reports status by repo/run_id, and retries failed step", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    const mockState: MockGitHubState = {
      authUser: "octocat",
      orgs: new Set(),
      repos: new Map(),
      failOnceOnStep: "milestones",
    };
    const blueprint = {
      repo: { name: "retry-app" },
      labels: [{ name: "chore", color: "ededed" }],
      milestones: [{ title: "M1" }],
      issues: [{ title: "Task 1", labels: ["chore"], milestone: "M1" }],
    };

    try {
      const { client } = await setupClient(mockState, runsDir);

      // First run fails at milestones; issues should remain pending
      const failRun = await client.callTool({
        name: "github_provision_project",
        arguments: { blueprint, run_id: "run-retry-1" },
      });
      assert.equal(failRun.isError, true);
      const failData = JSON.parse(getText(failRun));
      assert.equal(failData.failed_step, "milestones");
      assert.equal(failData.overall_status, "failed");
      const issuesStep = failData.steps.find((s: { step: string }) => s.step === "issues");
      assert.equal(issuesStep.status, "pending");

      // Status lookup by repo
      const statusRes = await client.callTool({
        name: "github_get_provision_status",
        arguments: { repo: "retry-app" },
      });
      const statusData = JSON.parse(getText(statusRes));
      assert.equal(statusData.run_id, "run-retry-1");
      assert.equal(statusData.overall_status, "failed");

      // Retry milestones step
      const retryRes = await client.callTool({
        name: "github_retry_provision_step",
        arguments: { run_id: "run-retry-1", step_name: "milestones" },
      });
      assert.notEqual(retryRes.isError, true);
      const retryData = JSON.parse(getText(retryRes));
      const msStep = retryData.steps.find((s: { step: string }) => s.step === "milestones");
      assert.equal(msStep.status, "completed");

      // Resume remaining pending steps with same run_id
      const resumeRes = await client.callTool({
        name: "github_provision_project",
        arguments: { blueprint, run_id: "run-retry-1" },
      });
      assert.notEqual(resumeRes.isError, true);
      const resumeData = JSON.parse(getText(resumeRes));
      assert.equal(resumeData.overall_status, "completed");
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("handles PR, Actions, and Repo Context tools cleanly", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-mcp-test-"));
    const mockState: MockGitHubState = {
      authUser: "octocat",
      orgs: new Set(),
      repos: new Map([
        [
          "octocat/demo",
          {
            full_name: "octocat/demo",
            description: "Demo repo",
            private: false,
            html_url: "https://github.com/octocat/demo",
            clone_url: "https://github.com/octocat/demo.git",
            ssh_url: "git@github.com:octocat/demo.git",
            default_branch: "main",
            collaborators: new Map(),
            labels: new Map(),
            milestones: [],
            issues: [
              {
                number: 1,
                title: "Real issue",
                state: "open",
                html_url: "https://github.com/octocat/demo/issues/1",
                labels: [{ name: "bug" }],
                assignees: [],
                created_at: "2026-01-01T00:00:00Z",
              },
              {
                number: 2,
                title: "A PR disguised as issue",
                state: "open",
                html_url: "https://github.com/octocat/demo/pull/2",
                labels: [],
                assignees: [],
                created_at: "2026-01-01T00:00:00Z",
                pull_request: { url: "..." },
              },
            ],
            files: new Map(),
            protectedBranches: new Map(),
            variables: new Map(),
            deletedRefs: [],
          },
        ],
      ]),
    };

    try {
      const { client } = await setupClient(mockState, runsDir);

      // Repo context filters out PRs
      const ctxRes = await client.callTool({
        name: "github_get_repo_context",
        arguments: { repo: "demo" },
      });
      const ctxData = JSON.parse(getText(ctxRes));
      assert.equal(ctxData.default_branch, "main");
      assert.equal(ctxData.open_issues.length, 1);
      assert.equal(ctxData.open_issues[0].title, "Real issue");

      // Job log tails plain text
      const logRes = await client.callTool({
        name: "github_get_job_log",
        arguments: { repo: "demo", job_id: 202, tail_lines: 2 },
      });
      assert.equal(getText(logRes), "line 4\nline 5");

      // Merge PR with delete_source_branch=true
      const mergeRes = await client.callTool({
        name: "github_merge_pull_request",
        arguments: {
          repo: "demo",
          pull_number: 7,
          merge_method: "squash",
          delete_source_branch: true,
        },
      });
      const mergeData = JSON.parse(getText(mergeRes));
      assert.equal(mergeData.merged, true);
      assert.equal(mergeData.source_branch_deleted, true);
      assert.deepEqual(mockState.repos.get("octocat/demo")?.deletedRefs, [
        "heads/feat/mcp",
      ]);

      // Error handling does not crash server
      const errRes = await client.callTool({
        name: "github_get_repo_context",
        arguments: { repo: "does-not-exist" },
      });
      assert.equal(errRes.isError, true);
      const errData = JSON.parse(getText(errRes));
      assert.equal(errData.status, 404);
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("lists repositories for authenticated user and organizations with visibility filters", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-list-repos-"));
    const baseFields = {
      description: null,
      default_branch: "main",
      collaborators: new Map(),
      labels: new Map(),
      milestones: [],
      issues: [],
      files: new Map(),
      protectedBranches: new Map(),
      variables: new Map(),
      deletedRefs: [],
    };
    const mockState: MockGitHubState = {
      authUser: "octocat",
      orgs: new Set(["acme-org"]),
      repos: new Map([
        [
          "octocat/public-app",
          {
            ...baseFields,
            full_name: "octocat/public-app",
            private: false,
            html_url: "https://github.com/octocat/public-app",
            clone_url: "https://github.com/octocat/public-app.git",
            ssh_url: "git@github.com:octocat/public-app.git",
          },
        ],
        [
          "octocat/secret-app",
          {
            ...baseFields,
            full_name: "octocat/secret-app",
            private: true,
            html_url: "https://github.com/octocat/secret-app",
            clone_url: "https://github.com/octocat/secret-app.git",
            ssh_url: "git@github.com:octocat/secret-app.git",
          },
        ],
        [
          "acme-org/org-service",
          {
            ...baseFields,
            full_name: "acme-org/org-service",
            private: true,
            html_url: "https://github.com/acme-org/org-service",
            clone_url: "https://github.com/acme-org/org-service.git",
            ssh_url: "git@github.com:acme-org/org-service.git",
          },
        ],
      ]),
    };

    try {
      const { client } = await setupClient(mockState, runsDir);

      const allRes = await client.callTool({
        name: "github_list_repositories",
        arguments: {},
      });
      const allData = JSON.parse(getText(allRes));
      assert.equal(allData.owner, "octocat");
      assert.equal(allData.count, 2);

      const privateRes = await client.callTool({
        name: "github_list_repositories",
        arguments: { visibility: "private" },
      });
      const privateData = JSON.parse(getText(privateRes));
      assert.equal(privateData.count, 1);
      assert.equal(privateData.repositories[0].name, "secret-app");

      const orgRes = await client.callTool({
        name: "github_list_repositories",
        arguments: { owner: "acme-org" },
      });
      const orgData = JSON.parse(getText(orgRes));
      assert.equal(orgData.owner, "acme-org");
      assert.equal(orgData.count, 1);
      assert.equal(orgData.repositories[0].full_name, "acme-org/org-service");
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });

  it("creates remote branches and commits files atomically while protecting default branch", async () => {
    const runsDir = await mkdtemp(path.join(os.tmpdir(), "octoforge-gitops-"));
    const mockState: MockGitHubState = {
      authUser: "octocat",
      orgs: new Set(),
      repos: new Map([
        [
          "octocat/demo",
          {
            full_name: "octocat/demo",
            description: "Demo",
            private: false,
            html_url: "https://github.com/octocat/demo",
            clone_url: "https://github.com/octocat/demo.git",
            ssh_url: "git@github.com:octocat/demo.git",
            default_branch: "main",
            collaborators: new Map(),
            labels: new Map(),
            milestones: [],
            issues: [],
            files: new Map(),
            protectedBranches: new Map(),
            variables: new Map(),
            deletedRefs: [],
            refs: new Map([["heads/main", "main-sha-0"]]),
          },
        ],
      ]),
    };

    try {
      const { client } = await setupClient(mockState, runsDir);

      // 1. Create branch from default branch
      const branchRes = await client.callTool({
        name: "github_create_branch",
        arguments: { repo: "demo", branch: "feat/remote-commit" },
      });
      assert.notEqual(branchRes.isError, true);
      const branchData = JSON.parse(getText(branchRes));
      assert.equal(branchData.branch, "feat/remote-commit");
      assert.equal(branchData.from_branch, "main");
      assert.equal(branchData.sha, "main-sha-0");

      // 2. Direct commit to main is blocked by default
      const blockedRes = await client.callTool({
        name: "github_commit_files",
        arguments: {
          repo: "demo",
          branch: "main",
          message: "chore: direct commit",
          files: [{ path: "README.md", content: "hi" }],
        },
      });
      assert.equal(blockedRes.isError, true);
      assert.match(getText(blockedRes), /Direct commits to the default branch/);

      // 3. Atomic multi-file commit (add + delete) on feature branch succeeds
      const commitRes = await client.callTool({
        name: "github_commit_files",
        arguments: {
          repo: "demo",
          branch: "feat/remote-commit",
          message: "feat: add index and remove old file",
          files: [
            { path: "src/app.ts", content: "export const ok = true;\n" },
            { path: "old.txt", delete: true },
          ],
        },
      });
      assert.notEqual(commitRes.isError, true);
      const commitData = JSON.parse(getText(commitRes));
      assert.equal(commitData.branch, "feat/remote-commit");
      assert.equal(commitData.branch_created, false);
      assert.deepEqual(commitData.files_updated, ["src/app.ts"]);
      assert.deepEqual(commitData.files_deleted, ["old.txt"]);

      const repoObj = mockState.repos.get("octocat/demo");
      const deletedEntry = repoObj?.lastTreeEntries?.find(
        (e) => e.path === "old.txt"
      );
      assert.equal(deletedEntry?.sha, null);

      // 4. Commit with create_branch_if_missing=true creates branch automatically
      const autoBranchRes = await client.callTool({
        name: "github_commit_files",
        arguments: {
          repo: "demo",
          branch: "feat/auto-created",
          create_branch_if_missing: true,
          message: "feat: bootstrap branch",
          files: [{ path: "hello.txt", content: "world" }],
        },
      });
      assert.notEqual(autoBranchRes.isError, true);
      const autoBranchData = JSON.parse(getText(autoBranchRes));
      assert.equal(autoBranchData.branch_created, true);
      assert.ok(repoObj?.refs?.has("heads/feat/auto-created"));

      // 5. Direct commit to main allowed when allow_default_branch=true
      const allowedMainRes = await client.callTool({
        name: "github_commit_files",
        arguments: {
          repo: "demo",
          branch: "main",
          allow_default_branch: true,
          message: "docs: update readme",
          files: [{ path: "README.md", content: "updated" }],
        },
      });
      assert.notEqual(allowedMainRes.isError, true);
    } finally {
      await rm(runsDir, { recursive: true, force: true });
    }
  });
});
