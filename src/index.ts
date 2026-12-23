#!/usr/bin/env node
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Octokit } from "@octokit/rest";
import type { AppConfig } from "./helpers.js";
import { registerActionTools } from "./tools/actions.js";
import { registerBlueprintTools } from "./tools/blueprints.js";
import { registerPullRequestTools } from "./tools/pullRequests.js";
import { registerRepoContextTools } from "./tools/repoContext.js";

export function createGitHubMcpServer(
  octokit: Octokit,
  config: AppConfig
): McpServer {
  const server = new McpServer({
    name: "octoforge-mcp",
    version: "1.0.0",
  });

  registerPullRequestTools(server, octokit, config);
  registerActionTools(server, octokit, config);
  registerRepoContextTools(server, octokit, config);
  registerBlueprintTools(server, octokit, config);

  return server;
}

export function loadConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): AppConfig {
  const githubToken = env.GITHUB_TOKEN?.trim();
  if (!githubToken) {
    throw new Error("GITHUB_TOKEN environment variable is required.");
  }

  const defaultOwner = env.GITHUB_OWNER?.trim() || undefined;
  const defaultRunsDir = path.join(os.homedir(), ".octoforge-mcp", "runs");
  const runsDir = path.resolve(env.RUNS_DIR?.trim() || defaultRunsDir);

  return {
    githubToken,
    defaultOwner,
    runsDir,
  };
}

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfigFromEnv(process.env);
  } catch (err) {
    console.error(
      `[octoforge-mcp] Startup error: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }

  const octokit = new Octokit({ auth: config.githubToken });
  const server = createGitHubMcpServer(octokit, config);
  const transport = new StdioServerTransport();

  await server.connect(transport);
  console.error(
    `[octoforge-mcp] Server running on stdio (runsDir=${config.runsDir}, defaultOwner=${config.defaultOwner ?? "<none>"})`
  );
}

function isDirectEntryPoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    const entryPath = realpathSync(path.resolve(process.argv[1]));
    const modulePath = realpathSync(fileURLToPath(import.meta.url));
    return entryPath === modulePath;
  } catch {
    return false;
  }
}

if (isDirectEntryPoint()) {
  main().catch((err) => {
    console.error(
      `[octoforge-mcp] Fatal error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`
    );
    process.exit(1);
  });
}
