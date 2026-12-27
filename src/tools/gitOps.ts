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

const BranchNameSchema = z
  .string()
  .min(1, "Branch name is required")
  .refine(
    (b) =>
      !b.startsWith("/") &&
      !b.endsWith("/") &&
      !b.includes("..") &&
      !b.includes("//") &&
      !/\s/.test(b),
    "Branch name must be a valid Git branch name without whitespace, '..', or leading/trailing '/'"
  );

const CommitFileSchema = z
  .object({
    path: z
      .string()
      .min(1, "File path is required")
      .refine(
        (p) => !p.startsWith("/") && !p.includes("..") && !p.includes("\\"),
        "File path must be a relative POSIX path without leading '/', '\\', or '..'"
      ),
    content: z
      .string()
      .optional()
      .describe("File content (required unless delete is true)"),
    encoding: z
      .enum(["utf-8", "base64"])
      .default("utf-8")
      .describe("Encoding of the content field"),
    delete: z
      .boolean()
      .default(false)
      .describe("Set true to delete this file from the repository in this commit"),
  })
  .refine((f) => f.delete || f.content !== undefined, {
    message: "content is required when delete is false",
  });

export function registerGitOpsTools(
  server: McpServer,
  octokit: Octokit,
  config: AppConfig
): void {
  server.registerTool(
    "github_create_branch",
    {
      description:
        "Create a new remote branch in a GitHub repository from a base branch (defaults to the repository's default branch).",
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
        branch: BranchNameSchema.describe("Name of the new branch to create"),
        from_branch: BranchNameSchema.optional().describe(
          "Source branch to branch off from (defaults to the repo's default_branch)"
        ),
      },
    },
    async ({ repo, owner, branch, from_branch }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);

        let sourceBranch = from_branch;
        if (!sourceBranch) {
          const { data: repoData } = await octokit.repos.get({
            owner: resolvedOwner,
            repo,
          });
          sourceBranch = repoData.default_branch;
        }

        const { data: baseRef } = await octokit.git.getRef({
          owner: resolvedOwner,
          repo,
          ref: `heads/${sourceBranch}`,
        });

        const { data: createdRef } = await octokit.git.createRef({
          owner: resolvedOwner,
          repo,
          ref: `refs/heads/${branch}`,
          sha: baseRef.object.sha,
        });

        return formatJsonResult({
          branch,
          ref: createdRef.ref,
          sha: createdRef.object.sha,
          from_branch: sourceBranch,
          url: `https://github.com/${resolvedOwner}/${repo}/tree/${encodeURIComponent(branch)}`,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_commit_files",
    {
      description:
        "Create an atomic multi-file commit (add, update, and/or delete files) and update a remote branch directly via the GitHub Git Data API (no local git clone or SSH required). Blocks direct commits to the default branch unless allow_default_branch is true.",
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
        branch: BranchNameSchema.describe("Target branch to commit to"),
        message: z.string().min(1).describe("Commit message"),
        files: z
          .array(CommitFileSchema)
          .min(1, "At least one file change is required")
          .describe("List of files to create, update, or delete atomically"),
        allow_default_branch: z
          .boolean()
          .default(false)
          .describe(
            "Explicit opt-in required to commit directly to the repository's default branch (e.g. main/master)"
          ),
        create_branch_if_missing: z
          .boolean()
          .default(false)
          .describe(
            "If true and target branch does not exist, automatically create it from from_branch (or default_branch) with this commit"
          ),
        from_branch: BranchNameSchema.optional().describe(
          "Base branch to use when create_branch_if_missing is true (defaults to repo default_branch)"
        ),
      },
    },
    async ({
      repo,
      owner,
      branch,
      message,
      files,
      allow_default_branch,
      create_branch_if_missing,
      from_branch,
    }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);

        // Guard against duplicate paths in the same commit
        const seenPaths = new Set<string>();
        for (const f of files) {
          if (seenPaths.has(f.path)) {
            return formatErrorResult(
              new Error(`Duplicate file path in commit: "${f.path}"`)
            );
          }
          seenPaths.add(f.path);
        }

        const { data: repoData } = await octokit.repos.get({
          owner: resolvedOwner,
          repo,
        });
        const defaultBranch = repoData.default_branch;

        if (branch === defaultBranch && !allow_default_branch) {
          return formatErrorResult(
            new Error(
              `Direct commits to the default branch "${defaultBranch}" are blocked by default. Commit to a feature branch (or pass allow_default_branch: true to override).`
            )
          );
        }

        let parentSha: string;
        let branchNeedsCreation = false;

        try {
          const { data: refData } = await octokit.git.getRef({
            owner: resolvedOwner,
            repo,
            ref: `heads/${branch}`,
          });
          parentSha = refData.object.sha;
        } catch (err) {
          if (isHttpStatus(err, 404) && create_branch_if_missing) {
            const baseBranch = from_branch ?? defaultBranch;
            const { data: baseRef } = await octokit.git.getRef({
              owner: resolvedOwner,
              repo,
              ref: `heads/${baseBranch}`,
            });
            parentSha = baseRef.object.sha;
            branchNeedsCreation = true;
          } else {
            throw err;
          }
        }

        const { data: parentCommit } = await octokit.git.getCommit({
          owner: resolvedOwner,
          repo,
          commit_sha: parentSha,
        });

        const treeEntries: Array<{
          path: string;
          mode: "100644";
          type: "blob";
          sha: string | null;
        }> = [];
        const filesUpdated: string[] = [];
        const filesDeleted: string[] = [];

        for (const file of files) {
          if (file.delete) {
            treeEntries.push({
              path: file.path,
              mode: "100644",
              type: "blob",
              sha: null,
            });
            filesDeleted.push(file.path);
          } else {
            const { data: blob } = await octokit.git.createBlob({
              owner: resolvedOwner,
              repo,
              content: file.content ?? "",
              encoding: file.encoding,
            });
            treeEntries.push({
              path: file.path,
              mode: "100644",
              type: "blob",
              sha: blob.sha,
            });
            filesUpdated.push(file.path);
          }
        }

        const { data: newTree } = await octokit.git.createTree({
          owner: resolvedOwner,
          repo,
          base_tree: parentCommit.tree.sha,
          tree: treeEntries,
        });

        const { data: newCommit } = await octokit.git.createCommit({
          owner: resolvedOwner,
          repo,
          message,
          tree: newTree.sha,
          parents: [parentSha],
        });

        if (branchNeedsCreation) {
          await octokit.git.createRef({
            owner: resolvedOwner,
            repo,
            ref: `refs/heads/${branch}`,
            sha: newCommit.sha,
          });
        } else {
          await octokit.git.updateRef({
            owner: resolvedOwner,
            repo,
            ref: `heads/${branch}`,
            sha: newCommit.sha,
            force: false,
          });
        }

        return formatJsonResult({
          branch,
          branch_created: branchNeedsCreation,
          commit_sha: newCommit.sha,
          tree_sha: newTree.sha,
          parent_sha: parentSha,
          message,
          url: newCommit.html_url,
          files_updated: filesUpdated,
          files_deleted: filesDeleted,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );
}
