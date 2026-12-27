import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Octokit } from "@octokit/rest";
import { z } from "zod";
import {
  formatErrorResult,
  formatJsonResult,
  resolveOwner,
  type AppConfig,
} from "../helpers.js";

interface RepoSummarySource {
  name: string;
  full_name: string;
  description?: string | null;
  private: boolean;
  default_branch?: string;
  html_url: string;
  clone_url?: string;
  ssh_url?: string;
  language?: string | null;
  archived?: boolean;
  updated_at?: string | null;
  pushed_at?: string | null;
}

function mapRepoSummary(r: RepoSummarySource) {
  return {
    name: r.name,
    full_name: r.full_name,
    description: r.description ?? null,
    private: r.private,
    default_branch: r.default_branch ?? null,
    html_url: r.html_url,
    clone_url: r.clone_url ?? null,
    ssh_url: r.ssh_url ?? null,
    language: r.language ?? null,
    archived: r.archived ?? false,
    updated_at: r.updated_at ?? null,
    pushed_at: r.pushed_at ?? null,
  };
}

export function registerRepoContextTools(
  server: McpServer,
  octokit: Octokit,
  config: AppConfig
): void {
  server.registerTool(
    "github_list_repositories",
    {
      description:
        "List GitHub repositories for the authenticated user or a specific owner/organization with visibility and sorting filters.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        owner: z
          .string()
          .min(1)
          .optional()
          .describe(
            "GitHub username or organization. Defaults to GITHUB_OWNER or the authenticated user."
          ),
        visibility: z
          .enum(["all", "public", "private"])
          .default("all")
          .describe("Filter repositories by visibility"),
        sort: z
          .enum(["updated", "created", "pushed", "full_name"])
          .default("updated")
          .describe("Sort field for returned repositories"),
        per_page: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(30)
          .describe("Number of repositories per page (max 100)"),
        page: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe("Page number to retrieve"),
      },
    },
    async ({ owner, visibility, sort, per_page, page }) => {
      try {
        const targetOwner = owner?.trim() || config.defaultOwner?.trim();
        const { data: authUser } = await octokit.users.getAuthenticated();

        let repos: RepoSummarySource[] = [];
        let resolvedScope = authUser.login;

        if (
          !targetOwner ||
          targetOwner.toLowerCase() === authUser.login.toLowerCase()
        ) {
          resolvedScope = authUser.login;
          const { data } = await octokit.repos.listForAuthenticatedUser({
            visibility,
            affiliation: "owner",
            sort,
            per_page,
            page,
          });
          repos = data;
        } else {
          resolvedScope = targetOwner;
          const { data: account } = await octokit.users.getByUsername({
            username: targetOwner,
          });

          if (account.type === "Organization") {
            const orgType =
              visibility === "public"
                ? "public"
                : visibility === "private"
                  ? "private"
                  : "all";
            const { data } = await octokit.repos.listForOrg({
              org: targetOwner,
              type: orgType,
              sort,
              per_page,
              page,
            });
            repos = data;
          } else {
            const { data } = await octokit.repos.listForUser({
              username: targetOwner,
              type: "owner",
              sort,
              per_page,
              page,
            });
            repos = data.filter((r) => {
              if (visibility === "public") return !r.private;
              if (visibility === "private") return r.private;
              return true;
            });
          }
        }

        const mapped = repos.map(mapRepoSummary);

        return formatJsonResult({
          owner: resolvedScope,
          visibility,
          sort,
          page,
          per_page,
          count: mapped.length,
          repositories: mapped,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_get_repo_context",
    {
      description:
        "Get repository metadata (URLs, default branch) and optionally open issues (excluding Pull Requests).",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        repo: z.string().min(1).describe("Repository name"),
        owner: z
          .string()
          .min(1)
          .optional()
          .describe("Repository owner (defaults to GITHUB_OWNER)"),
        include_issues: z
          .boolean()
          .default(true)
          .describe("Whether to include open issues in the response"),
        issue_limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(20)
          .describe("Maximum number of open issues to return"),
      },
    },
    async ({ repo, owner, include_issues, issue_limit }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const { data: repoData } = await octokit.repos.get({
          owner: resolvedOwner,
          repo,
        });

        const openIssues: Array<{
          number: number;
          title: string;
          state: string;
          url: string;
          labels: string[];
          assignees: string[];
          created_at: string;
        }> = [];

        if (include_issues) {
          let page = 1;
          const perPage = Math.min(100, Math.max(issue_limit * 2, 30));
          while (openIssues.length < issue_limit) {
            const { data: items } = await octokit.issues.listForRepo({
              owner: resolvedOwner,
              repo,
              state: "open",
              per_page: perPage,
              page,
            });
            if (items.length === 0) break;

            for (const item of items) {
              if (item.pull_request) continue;
              openIssues.push({
                number: item.number,
                title: item.title,
                state: item.state,
                url: item.html_url,
                labels: item.labels
                  .map((l) => (typeof l === "string" ? l : l.name ?? ""))
                  .filter(Boolean),
                assignees: (item.assignees ?? []).map((a) => a.login),
                created_at: item.created_at,
              });
              if (openIssues.length >= issue_limit) break;
            }

            if (items.length < perPage) break;
            page += 1;
          }
        }

        return formatJsonResult({
          full_name: repoData.full_name,
          description: repoData.description,
          private: repoData.private,
          html_url: repoData.html_url,
          clone_url: repoData.clone_url,
          ssh_url: repoData.ssh_url,
          default_branch: repoData.default_branch,
          open_issues: openIssues,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );
}
