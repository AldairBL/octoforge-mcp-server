import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Octokit } from "@octokit/rest";
import { z } from "zod";
import {
  extractErrorInfo,
  formatErrorResult,
  formatJsonResult,
  isHttpStatus,
  resolveOwner,
  type AppConfig,
} from "../helpers.js";
import {
  normalizeBranchProtection,
  STEP_NAMES,
  validateBlueprint,
  type Blueprint,
  type StepName,
} from "../schemas/blueprint.js";
import {
  computeOverallStatus,
  createInitialState,
  findLatestRunByRepo,
  loadRunState,
  saveRunState,
  type ProvisionState,
} from "../state.js";

async function listAllLabels(octokit: Octokit, owner: string, repo: string) {
  const results: Array<{ name: string; color: string; description: string | null }> = [];
  let page = 1;
  while (true) {
    const { data } = await octokit.issues.listLabelsForRepo({
      owner,
      repo,
      per_page: 100,
      page,
    });
    for (const item of data) {
      results.push({
        name: item.name,
        color: item.color,
        description: item.description ?? null,
      });
    }
    if (data.length < 100) break;
    page += 1;
  }
  return results;
}

async function listAllMilestones(octokit: Octokit, owner: string, repo: string) {
  const results: Array<{ title: string; number: number; state: string }> = [];
  let page = 1;
  while (true) {
    const { data } = await octokit.issues.listMilestones({
      owner,
      repo,
      state: "all",
      per_page: 100,
      page,
    });
    for (const item of data) {
      results.push({
        title: item.title,
        number: item.number,
        state: item.state,
      });
    }
    if (data.length < 100) break;
    page += 1;
  }
  return results;
}

async function listAllIssues(octokit: Octokit, owner: string, repo: string) {
  const results: Array<{ title: string; number: number; state: string }> = [];
  let page = 1;
  while (true) {
    const { data } = await octokit.issues.listForRepo({
      owner,
      repo,
      state: "all",
      per_page: 100,
      page,
    });
    for (const item of data) {
      if (item.pull_request) continue;
      results.push({
        title: item.title,
        number: item.number,
        state: item.state,
      });
    }
    if (data.length < 100) break;
    page += 1;
  }
  return results;
}

async function listAllVariables(octokit: Octokit, owner: string, repo: string) {
  const results: Array<{ name: string; value: string }> = [];
  let page = 1;
  while (true) {
    const { data } = await octokit.actions.listRepoVariables({
      owner,
      repo,
      per_page: 100,
      page,
    });
    const variables = data.variables ?? [];
    for (const item of variables) {
      results.push({
        name: item.name,
        value: item.value,
      });
    }
    if (variables.length < 100) break;
    page += 1;
  }
  return results;
}

export async function executeStep(
  stepName: StepName,
  octokit: Octokit,
  owner: string,
  blueprint: Blueprint
): Promise<unknown> {
  const repo = blueprint.repo.name;

  switch (stepName) {
    case "create_repo": {
      try {
        const { data: existing } = await octokit.repos.get({ owner, repo });
        return {
          reused: true,
          full_name: existing.full_name,
          html_url: existing.html_url,
          default_branch: existing.default_branch,
        };
      } catch (err) {
        if (!isHttpStatus(err, 404)) {
          throw err;
        }
      }

      const repoPayload = {
        name: repo,
        description: blueprint.repo.description,
        private: blueprint.repo.private,
        auto_init: blueprint.repo.auto_init,
        has_issues: blueprint.repo.has_issues,
        has_projects: blueprint.repo.has_projects,
        has_wiki: blueprint.repo.has_wiki,
      };

      const { data: authUser } = await octokit.users.getAuthenticated();
      if (authUser.login.toLowerCase() === owner.toLowerCase()) {
        const { data: created } =
          await octokit.repos.createForAuthenticatedUser(repoPayload);
        return {
          reused: false,
          created: true,
          full_name: created.full_name,
          html_url: created.html_url,
          default_branch: created.default_branch,
        };
      }

      const { data: ownerAccount } = await octokit.users.getByUsername({
        username: owner,
      });
      if (ownerAccount.type === "Organization") {
        const { data: created } = await octokit.repos.createInOrg({
          org: owner,
          ...repoPayload,
        });
        return {
          reused: false,
          created: true,
          full_name: created.full_name,
          html_url: created.html_url,
          default_branch: created.default_branch,
        };
      }

      throw new Error(
        `Cannot create repository under user "${owner}" because authenticated user is "${authUser.login}" and "${owner}" is not an Organization.`
      );
    }

    case "collaborators": {
      if (blueprint.collaborators.length === 0) {
        return { skipped: true, count: 0 };
      }
      const processed: Array<{
        username: string;
        permission: string;
        status: number;
      }> = [];
      for (const collab of blueprint.collaborators) {
        const res = await octokit.repos.addCollaborator({
          owner,
          repo,
          username: collab.username,
          permission: collab.permission,
        });
        processed.push({
          username: collab.username,
          permission: collab.permission,
          status: res.status,
        });
      }
      return { collaborators: processed };
    }

    case "labels": {
      if (blueprint.labels.length === 0) {
        return { skipped: true, count: 0 };
      }
      const existingLabels = await listAllLabels(octokit, owner, repo);
      const existingMap = new Map(
        existingLabels.map((l) => [l.name.toLowerCase(), l])
      );

      const created: string[] = [];
      const updated: string[] = [];
      const unchanged: string[] = [];

      for (const label of blueprint.labels) {
        const existing = existingMap.get(label.name.toLowerCase());
        if (!existing) {
          await octokit.issues.createLabel({
            owner,
            repo,
            name: label.name,
            color: label.color,
            description: label.description,
          });
          created.push(label.name);
        } else {
          const colorChanged =
            existing.color.toLowerCase() !== label.color.toLowerCase();
          const descriptionChanged =
            label.description !== undefined &&
            (existing.description ?? "") !== label.description;

          if (colorChanged || descriptionChanged) {
            await octokit.issues.updateLabel({
              owner,
              repo,
              name: existing.name,
              new_name: label.name,
              color: label.color,
              description: label.description,
            });
            updated.push(label.name);
          } else {
            unchanged.push(label.name);
          }
        }
      }

      return { created, updated, unchanged };
    }

    case "milestones": {
      if (blueprint.milestones.length === 0) {
        return { skipped: true, count: 0 };
      }
      const existingMilestones = await listAllMilestones(octokit, owner, repo);
      const existingMap = new Map(
        existingMilestones.map((m) => [m.title.toLowerCase(), m])
      );

      const created: Array<{ title: string; number: number }> = [];
      const existing: Array<{ title: string; number: number }> = [];

      for (const ms of blueprint.milestones) {
        const found = existingMap.get(ms.title.toLowerCase());
        if (found) {
          existing.push({ title: found.title, number: found.number });
        } else {
          const { data } = await octokit.issues.createMilestone({
            owner,
            repo,
            title: ms.title,
            description: ms.description,
            due_on: ms.due_on,
            state: ms.state,
          });
          created.push({ title: data.title, number: data.number });
        }
      }

      return { created, existing };
    }

    case "issues": {
      if (blueprint.issues.length === 0) {
        return { skipped: true, count: 0 };
      }
      const existingIssues = await listAllIssues(octokit, owner, repo);
      const existingMap = new Map(
        existingIssues.map((i) => [i.title.toLowerCase(), i])
      );

      const needsMilestones = blueprint.issues.some((i) => Boolean(i.milestone));
      const milestoneMap = new Map<string, number>();
      if (needsMilestones) {
        const allMilestones = await listAllMilestones(octokit, owner, repo);
        for (const ms of allMilestones) {
          milestoneMap.set(ms.title.toLowerCase(), ms.number);
        }
      }

      const created: Array<{ title: string; number: number; url: string }> = [];
      const existing: Array<{ title: string; number: number }> = [];

      for (const issue of blueprint.issues) {
        const found = existingMap.get(issue.title.toLowerCase());
        if (found) {
          existing.push({ title: found.title, number: found.number });
          continue;
        }

        let milestoneNumber: number | undefined;
        if (issue.milestone) {
          milestoneNumber = milestoneMap.get(issue.milestone.toLowerCase());
          if (milestoneNumber === undefined) {
            throw new Error(
              `Milestone "${issue.milestone}" referenced by issue "${issue.title}" was not found in repository "${owner}/${repo}".`
            );
          }
        }

        const { data } = await octokit.issues.create({
          owner,
          repo,
          title: issue.title,
          body: issue.body,
          labels: issue.labels,
          assignees: issue.assignees,
          milestone: milestoneNumber,
        });

        created.push({
          title: data.title,
          number: data.number,
          url: data.html_url,
        });
      }

      return { created, existing };
    }

    case "base_files": {
      if (blueprint.base_files.length === 0) {
        return { skipped: true, count: 0 };
      }
      const created: Array<{ path: string; sha: string | undefined }> = [];
      const skippedExisting: string[] = [];

      for (const file of blueprint.base_files) {
        let exists = false;
        try {
          await octokit.repos.getContent({
            owner,
            repo,
            path: file.path,
            ...(file.branch ? { ref: file.branch } : {}),
          });
          exists = true;
        } catch (err) {
          if (!isHttpStatus(err, 404)) {
            throw err;
          }
        }

        if (exists) {
          skippedExisting.push(file.path);
          continue;
        }

        const { data } = await octokit.repos.createOrUpdateFileContents({
          owner,
          repo,
          path: file.path,
          message: file.message ?? `chore: add ${file.path}`,
          content: Buffer.from(file.content, "utf8").toString("base64"),
          ...(file.branch ? { branch: file.branch } : {}),
        });

        created.push({
          path: file.path,
          sha: data.content?.sha,
        });
      }

      return { created, skipped_existing: skippedExisting };
    }

    case "branch_protection": {
      const rules = normalizeBranchProtection(blueprint.branch_protection);
      if (rules.length === 0) {
        return { skipped: true, count: 0 };
      }

      const applied: Array<{ branch: string; protected: boolean }> = [];
      for (const rule of rules) {
        await octokit.repos.updateBranchProtection({
          owner,
          repo,
          branch: rule.branch,
          required_status_checks: rule.required_status_checks,
          enforce_admins: rule.enforce_admins,
          required_pull_request_reviews: rule.required_pull_request_reviews,
          restrictions: rule.restrictions,
        });
        applied.push({ branch: rule.branch, protected: true });
      }

      return { protected_branches: applied };
    }

    case "variables": {
      if (blueprint.variables.length === 0) {
        return { skipped: true, count: 0 };
      }
      const existingVars = await listAllVariables(octokit, owner, repo);
      const existingMap = new Map(
        existingVars.map((v) => [v.name.toUpperCase(), v])
      );

      const created: string[] = [];
      const updated: string[] = [];
      const unchanged: string[] = [];

      for (const variable of blueprint.variables) {
        const existing = existingMap.get(variable.name.toUpperCase());
        if (!existing) {
          await octokit.actions.createRepoVariable({
            owner,
            repo,
            name: variable.name,
            value: variable.value,
          });
          created.push(variable.name);
        } else if (existing.value !== variable.value) {
          await octokit.actions.updateRepoVariable({
            owner,
            repo,
            name: existing.name,
            value: variable.value,
          });
          updated.push(existing.name);
        } else {
          unchanged.push(existing.name);
        }
      }

      return { created, updated, unchanged };
    }
  }
}

function buildStatusSummary(state: ProvisionState) {
  return {
    run_id: state.run_id,
    owner: state.owner,
    repo: state.repo,
    overall_status: computeOverallStatus(state.steps),
    created_at: state.created_at,
    updated_at: state.updated_at,
    steps: STEP_NAMES.map((stepName) => ({
      step: stepName,
      ...state.steps[stepName],
    })),
  };
}

export function registerBlueprintTools(
  server: McpServer,
  octokit: Octokit,
  config: AppConfig
): void {
  server.registerTool(
    "github_validate_blueprint",
    {
      description:
        "Validate a GitHub project blueprint against BlueprintSchema and consistency rules (duplicates, missing label/milestone references).",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        blueprint: z
          .record(z.unknown())
          .describe("Blueprint object to validate"),
      },
    },
    async ({ blueprint }) => {
      try {
        const result = validateBlueprint(blueprint);
        return formatJsonResult({
          valid: result.valid,
          errors: result.errors,
          warnings: result.warnings,
        });
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_provision_project",
    {
      description:
        "Idempotently provision a GitHub repository and its resources in strict order, persisting progress after each step in RUNS_DIR/{run_id}.json.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        blueprint: z
          .record(z.unknown())
          .describe("Blueprint object describing the repository to provision"),
        owner: z
          .string()
          .min(1)
          .optional()
          .describe("Repository owner or org (defaults to GITHUB_OWNER)"),
        run_id: z
          .string()
          .min(1)
          .optional()
          .describe("Optional run ID to create or resume an existing run"),
      },
    },
    async ({ blueprint: rawBlueprint, owner, run_id }) => {
      try {
        const validation = validateBlueprint(rawBlueprint);
        if (!validation.valid || !validation.blueprint) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: "Blueprint validation failed",
                    errors: validation.errors,
                    warnings: validation.warnings,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const blueprint = validation.blueprint;
        const resolvedOwner = resolveOwner(owner, config.defaultOwner);
        const resolvedRunId =
          run_id?.trim() || `${blueprint.repo.name}-${randomUUID().slice(0, 8)}`;

        let state = await loadRunState(config.runsDir, resolvedRunId);
        if (state) {
          if (
            state.repo !== blueprint.repo.name ||
            state.owner !== resolvedOwner
          ) {
            return formatErrorResult(
              new Error(
                `Run "${resolvedRunId}" belongs to "${state.owner}/${state.repo}", not "${resolvedOwner}/${blueprint.repo.name}".`
              )
            );
          }
          state.blueprint = blueprint;
        } else {
          state = createInitialState({
            run_id: resolvedRunId,
            repo: blueprint.repo.name,
            owner: resolvedOwner,
            blueprint,
          });
          await saveRunState(config.runsDir, state);
        }

        let failedStep: StepName | undefined;

        for (const stepName of STEP_NAMES) {
          if (state.steps[stepName]?.status === "completed") {
            continue;
          }

          try {
            const evidence = await executeStep(
              stepName,
              octokit,
              resolvedOwner,
              blueprint
            );
            state.steps[stepName] = {
              status: "completed",
              evidence,
            };
            await saveRunState(config.runsDir, state);
          } catch (stepErr) {
            const info = extractErrorInfo(stepErr);
            state.steps[stepName] = {
              status: "failed",
              error:
                info.status !== undefined
                  ? `[HTTP ${info.status}] ${info.error}`
                  : info.error,
            };
            await saveRunState(config.runsDir, state);
            failedStep = stepName;
            break;
          }
        }

        const summary = {
          ...buildStatusSummary(state),
          ...(validation.warnings.length > 0
            ? { warnings: validation.warnings }
            : {}),
          ...(failedStep ? { failed_step: failedStep } : {}),
        };

        if (failedStep) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(summary, null, 2),
              },
            ],
          };
        }

        return formatJsonResult(summary);
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_get_provision_status",
    {
      description:
        "Read provisioning status from RUNS_DIR by run_id or the latest run associated with repo.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        run_id: z
          .string()
          .min(1)
          .optional()
          .describe("Provisioning run ID"),
        repo: z
          .string()
          .min(1)
          .optional()
          .describe("Repository name (used to find the latest run when run_id is omitted)"),
      },
    },
    async ({ run_id, repo }) => {
      try {
        if (!run_id && !repo) {
          return formatErrorResult(
            new Error("At least one of 'run_id' or 'repo' must be provided.")
          );
        }

        const state = run_id
          ? await loadRunState(config.runsDir, run_id)
          : await findLatestRunByRepo(config.runsDir, repo!);

        if (!state) {
          return formatErrorResult(
            new Error(
              run_id
                ? `No provisioning run found with run_id "${run_id}".`
                : `No provisioning runs found for repo "${repo}".`
            )
          );
        }

        return formatJsonResult(buildStatusSummary(state));
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );

  server.registerTool(
    "github_retry_provision_step",
    {
      description:
        "Re-execute a single failed or pending provisioning step idempotently from RUNS_DIR/{run_id}.json and update state.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        run_id: z.string().min(1).describe("Provisioning run ID"),
        step_name: z
          .enum(STEP_NAMES)
          .describe("Name of the provisioning step to retry"),
      },
    },
    async ({ run_id, step_name }) => {
      try {
        const state = await loadRunState(config.runsDir, run_id);
        if (!state) {
          return formatErrorResult(
            new Error(`No provisioning run found with run_id "${run_id}".`)
          );
        }

        const currentStep = state.steps[step_name] ?? { status: "pending" as const };
        if (currentStep.status !== "failed" && currentStep.status !== "pending") {
          return formatErrorResult(
            new Error(
              `Step "${step_name}" in run "${run_id}" has status "${currentStep.status}". Only "failed" or "pending" steps can be retried.`
            )
          );
        }

        try {
          const evidence = await executeStep(
            step_name,
            octokit,
            state.owner,
            state.blueprint
          );
          state.steps[step_name] = {
            status: "completed",
            evidence,
          };
          await saveRunState(config.runsDir, state);

          return formatJsonResult({
            retried_step: step_name,
            ...buildStatusSummary(state),
          });
        } catch (stepErr) {
          const info = extractErrorInfo(stepErr);
          state.steps[step_name] = {
            status: "failed",
            error:
              info.status !== undefined
                ? `[HTTP ${info.status}] ${info.error}`
                : info.error,
          };
          await saveRunState(config.runsDir, state);

          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    retried_step: step_name,
                    ...buildStatusSummary(state),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
      } catch (err) {
        return formatErrorResult(err);
      }
    }
  );
}
