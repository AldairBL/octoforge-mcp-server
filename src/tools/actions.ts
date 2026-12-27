import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Octokit } from "@octokit/rest";
import { z } from "zod";
import {
  formatErrorResult,
  formatJsonResult,
  formatTextResult,
  resolveOwner,
  type AppConfig,
} from "../helpers.js";

const WORKFLOW_RUN_STATUSES = [
  "completed",
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending",
] as const;

function decodeLogPayload(data: unknown): string {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(
      "utf8"
    );
  }
  return String(data ?? "");
}

export function registerActionTools(
  server: McpServer,
  octokit: Octokit,
  config: AppConfig
): void {
  server.registerTool(
    "github_list_workflow_runs",
    {
      description:
        "List GitHub Actions workflow runs for a repository with optional branch and status filters.",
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
        branch: z.string().min(1).optional().describe("Filter by branch name"),
        status: z
          .enum(WORKFLOW_RUN_STATUSES)
          .optional()
          .describe("Filter by workflow run status or conclusion"),
        per_page: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(10)
          .describe("Maximum number of workflow runs to return"),
      },
    },
    async ({ repo, owner, branch, status, per_page }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const { data } = await octokit.actions.listWorkflowRunsForRepo({
          owner: resolvedOwner,
          repo,
          branch,
          status,
          per_page,
        });

        return formatJsonResult({
          total_count: data.total_count,
          workflow_runs: data.workflow_runs.map((run) => ({
            id: run.id,
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            branch: run.head_branch,
            url: run.html_url,
            created_at: run.created_at,
          })),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_get_workflow_run_detail",
    {
      description:
        "Get detailed jobs and step execution statuses for a GitHub Actions workflow run.",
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
        run_id: z
          .number()
          .int()
          .positive()
          .describe("Workflow run ID"),
      },
    },
    async ({ repo, owner, run_id }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const { data } = await octokit.actions.listJobsForWorkflowRun({
          owner: resolvedOwner,
          repo,
          run_id,
          per_page: 100,
        });

        return formatJsonResult({
          run_id,
          total_count: data.total_count,
          jobs: data.jobs.map((job) => ({
            id: job.id,
            name: job.name,
            status: job.status,
            conclusion: job.conclusion,
            started_at: job.started_at,
            completed_at: job.completed_at,
            steps: (job.steps ?? []).map((step) => ({
              number: step.number,
              name: step.name,
              status: step.status,
              conclusion: step.conclusion,
              started_at: step.started_at,
              completed_at: step.completed_at,
            })),
          })),
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_get_job_log",
    {
      description:
        "Download logs for a specific GitHub Actions job and return the last tail_lines lines as plain text.",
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
        job_id: z.number().int().positive().describe("Workflow job ID"),
        tail_lines: z
          .number()
          .int()
          .min(1)
          .max(5000)
          .default(100)
          .describe("Number of trailing lines to return"),
      },
    },
    async ({ repo, owner, job_id, tail_lines }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const response = await octokit.actions.downloadJobLogsForWorkflowRun({
          owner: resolvedOwner,
          repo,
          job_id,
        });

        const rawText = decodeLogPayload(response.data);
        const lines = rawText.split(/\r?\n/);
        if (lines.length > 0 && lines[lines.length - 1] === "") {
          lines.pop();
        }
        const tailed = lines.slice(-tail_lines).join("\n");

        return formatTextResult(tailed);
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_rerun_failed_jobs",
    {
      description:
        "Re-run only the failed or cancelled jobs in a GitHub Actions workflow run.",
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
        run_id: z
          .number()
          .int()
          .positive()
          .describe("Workflow run ID to retry failed jobs for"),
      },
    },
    async ({ repo, owner, run_id }) => {
      try {
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        await octokit.actions.reRunWorkflowFailedJobs({
          owner: resolvedOwner,
          repo,
          run_id,
        });

        return formatJsonResult({
          run_id,
          status: "rerun_triggered",
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );
}
