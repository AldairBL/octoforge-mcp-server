#!/usr/bin/env node
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Octokit } from "@octokit/rest";
import type { AppConfig } from "./helpers.js";
import { getInstallHelpText, runInstallCli } from "./install.js";
import { registerActionTools } from "./tools/actions.js";
import { registerBlueprintTools } from "./tools/blueprints.js";
import { registerGitOpsTools } from "./tools/gitOps.js";
import { registerPullRequestTools } from "./tools/pullRequests.js";
import { registerRepoContextTools } from "./tools/repoContext.js";

export const SERVER_VERSION = "1.2.0";

export function createGitHubMcpServer(
  octokit: Octokit,
  config: AppConfig
): McpServer {
  const server = new McpServer({
    name: "octoforge-mcp",
    version: SERVER_VERSION,
  });

  registerPullRequestTools(server, octokit, config);
  registerActionTools(server, octokit, config);
  registerRepoContextTools(server, octokit, config);
  registerBlueprintTools(server, octokit, config);
  registerGitOpsTools(server, octokit, config);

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

function printRootHelp(): void {
  process.stdout.write(`octoforge-mcp v${SERVER_VERSION}

Usage:
  octoforge-mcp                           Start the MCP server over stdio (requires GITHUB_TOKEN)
  octoforge-mcp install [agent...] [opts] Register octoforge-mcp in AI agents automatically
  octoforge-mcp --version                 Print version
  octoforge-mcp --help                    Show this help message

${getInstallHelpText()}`);
}

async function runServer(): Promise<void> {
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

async function main(): Promise<void> {
  const cliArgs = process.argv.slice(2);
  const firstArg = cliArgs[0];

  if (firstArg === "install") {
    const exitCode = await runInstallCli(cliArgs.slice(1));
    process.exit(exitCode);
  }

  if (firstArg === "--help" || firstArg === "-h") {
    printRootHelp();
    process.exit(0);
  }

  if (firstArg === "--version" || firstArg === "-v") {
    process.stdout.write(`${SERVER_VERSION}\n`);
    process.exit(0);
  }

  if (firstArg !== undefined) {
    console.error(
      `[octoforge-mcp] Unknown command "${firstArg}". Run "octoforge-mcp --help" for usage.`
    );
    process.exit(1);
  }

  await runServer();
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
