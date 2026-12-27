import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Octokit } from "@octokit/rest";
import { z } from "zod";
import {
  formatErrorResult,
  formatJsonResult,
  isHttpStatus,
  resolveOwner,
  type AppConfig,
} from "../helpers.js";

export function registerPullRequestTools(
  server: McpServer,
  octokit: Octokit,
  config: AppConfig
): void {
  server.registerTool(
    "github_create_pull_request",
    {
      description:
        "Create a new Pull Request in a GitHub repository from source_branch to target_branch.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        repo: z.string().min(1).describe("Repository name"),
        owner: z
          .string()
          .min(1)
          .optional()
          .describe("Repository owner (defaults to GITHUB_OWNER)"),
        source_branch: z.string().min(1).describe("Head/source branch name"),
        target_branch: z.string().min(1).describe("Base/target branch name"),
        title: z.string().min(1).describe("Pull Request title"),
        body: z.string().optional().describe("Pull Request description body"),
      },
    },
    async ({ repo, owner, source_branch, target_branch, title, body }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const { data } = await octokit.pulls.create({
          owner: resolvedOwner,
          repo,
          head: source_branch,
          base: target_branch,
          title,
          body,
        });

        return formatJsonResult({
          number: data.number,
          url: data.html_url,
          state: data.state,
          head: data.head.ref,
          base: data.base.ref,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_get_pull_request",
    {
      description:
        "Get Pull Request details including mergeable status and CI check runs for the head commit.",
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
        pull_number: z
          .number()
          .int()
          .positive()
          .describe("Pull Request number"),
      },
    },
    async ({ repo, owner, pull_number }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const { data: pr } = await octokit.pulls.get({
          owner: resolvedOwner,
          repo,
          pull_number,
        });

        const { data: checksData } = await octokit.checks.listForRef({
          owner: resolvedOwner,
          repo,
          ref: pr.head.sha,
          per_page: 100,
        });

        return formatJsonResult({
          number: pr.number,
          url: pr.html_url,
          title: pr.title,
          state: pr.state,
          mergeable: pr.mergeable,
          mergeable_state: pr.mergeable_state,
          head: pr.head.ref,
          base: pr.base.ref,
          head_sha: pr.head.sha,
          checks: checksData.check_runs.map((check) => ({
            name: check.name,
            status: check.status,
            conclusion: check.conclusion,
          })),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_merge_pull_request",
    {
      description:
        "Merge a Pull Request using merge, squash, or rebase, and optionally delete the source branch.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      inputSchema: {
        repo: z.string().min(1).describe("Repository name"),
        owner: z
          .string()
          .min(1)
          .optional()
          .describe("Repository owner (defaults to GITHUB_OWNER)"),
        pull_number: z
          .number()
          .int()
          .positive()
          .describe("Pull Request number"),
        merge_method: z
          .enum(["merge", "squash", "rebase"])
          .default("merge")
          .describe("Merge strategy"),
        delete_source_branch: z
          .boolean()
          .default(false)
          .describe("Delete the head branch after a successful merge"),
      },
    },
    async ({
      repo,
      owner,
      pull_number,
      merge_method,
      delete_source_branch,
    }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);

        let headRef: string | undefined;
        let isSameRepo = true;
        if (delete_source_branch) {
          const { data: pr } = await octokit.pulls.get({
            owner: resolvedOwner,
            repo,
            pull_number,
          });
          headRef = pr.head.ref;
          isSameRepo =
            !pr.head.repo ||
            pr.head.repo.full_name === pr.base.repo.full_name;
        }

        const { data: mergeResult } = await octokit.pulls.merge({
          owner: resolvedOwner,
          repo,
          pull_number,
          merge_method,
        });

        let sourceBranchDeleted = false;
        let branchDeleteNote: string | undefined;

        if (mergeResult.merged && delete_source_branch && headRef) {
          if (!isSameRepo) {
            branchDeleteNote =
              "Skipped branch deletion because the source branch belongs to a fork.";
          } else {
            try {
              await octokit.git.deleteRef({
                owner: resolvedOwner,
                repo,
                ref: `heads/${headRef}`,
              });
              sourceBranchDeleted = true;
            } catch (delErr) {
              if (isHttpStatus(delErr, 422) || isHttpStatus(delErr, 404)) {
                branchDeleteNote = `Source branch "${headRef}" was already deleted.`;
              } else {
                throw delErr;
              }
            }
          }
        }

        return formatJsonResult({
          merged: mergeResult.merged,
          sha: mergeResult.sha,
          message: mergeResult.message,
          source_branch_deleted: sourceBranchDeleted,
          ...(headRef && sourceBranchDeleted ? { deleted_branch: headRef } : {}),
          ...(branchDeleteNote ? { branch_delete_note: branchDeleteNote } : {}),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );
}
