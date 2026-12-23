import { spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

export const SUPPORTED_AGENTS = [
  "codex",
  "claude-code",
  "antigravity",
  "vscode",
  "claude-desktop",
  "cursor",
  "windsurf",
] as const;

export type AgentName = (typeof SUPPORTED_AGENTS)[number];

const AGENT_ALIASES: Record<string, AgentName> = {
  codex: "codex",
  "openai-codex": "codex",
  "claude-code": "claude-code",
  claude: "claude-code",
  antigravity: "antigravity",
  agy: "antigravity",
  vscode: "vscode",
  code: "vscode",
  "claude-desktop": "claude-desktop",
  cursor: "cursor",
  windsurf: "windsurf",
};

export interface InstallOptions {
  targets: AgentName[];
  all: boolean;
  token?: string;
  owner?: string;
  runsDir?: string;
  scope: "user" | "local" | "project";
  dryRun: boolean;
  help: boolean;
}

export interface InstallDeps {
  platform: NodeJS.Platform;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  commandExists: (cmd: string) => boolean;
  runCommand: (
    cmd: string,
    args: string[]
  ) => { status: number | null; stdout: string; stderr: string; error?: Error };
  log: (msg: string) => void;
  errorLog: (msg: string) => void;
  promptHidden?: (question: string) => Promise<string>;
  promptText?: (question: string) => Promise<string>;
  isTTY: boolean;
}

export interface InstallOutcome {
  agent: AgentName;
  ok: boolean;
  detail: string;
}

export function maskSecret(value: string): string {
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}****${value.slice(-2)}`;
}

export function parseInstallArgs(argv: string[]): InstallOptions {
  const opts: InstallOptions = {
    targets: [],
    all: false,
    scope: "user",
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      return opts;
    }
    if (arg === "--all") {
      opts.all = true;
      continue;
    }
    if (arg === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (arg === "--token" || arg === "-t") {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value for ${arg}`);
      opts.token = val;
      continue;
    }
    if (arg.startsWith("--token=")) {
      opts.token = arg.slice("--token=".length);
      continue;
    }
    if (arg === "--owner" || arg === "-o") {
      const val = argv[++i];
      if (!val) throw new Error(`Missing value for ${arg}`);
      opts.owner = val;
      continue;
    }
    if (arg.startsWith("--owner=")) {
      opts.owner = arg.slice("--owner=".length);
      continue;
    }
    if (arg === "--runs-dir") {
      const val = argv[++i];
      if (!val) throw new Error("Missing value for --runs-dir");
      opts.runsDir = val;
      continue;
    }
    if (arg.startsWith("--runs-dir=")) {
      opts.runsDir = arg.slice("--runs-dir=".length);
      continue;
    }
    if (arg === "--scope" || arg === "-s") {
      const val = argv[++i];
      if (val !== "user" && val !== "local" && val !== "project") {
        throw new Error(
          `Invalid --scope "${val ?? ""}". Must be one of: user, local, project.`
        );
      }
      opts.scope = val;
      continue;
    }
    if (arg.startsWith("--scope=")) {
      const val = arg.slice("--scope=".length);
      if (val !== "user" && val !== "local" && val !== "project") {
        throw new Error(
          `Invalid --scope "${val}". Must be one of: user, local, project.`
        );
      }
      opts.scope = val;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}". Run "octoforge-mcp install --help".`);
    }

    const normalized = AGENT_ALIASES[arg.toLowerCase()];
    if (!normalized) {
      throw new Error(
        `Unknown agent "${arg}". Supported agents: ${SUPPORTED_AGENTS.join(", ")}.`
      );
    }
    if (!opts.targets.includes(normalized)) {
      opts.targets.push(normalized);
    }
  }

  return opts;
}

export function getInstallHelpText(): string {
  return `Usage: octoforge-mcp install [agent...] [options]

Register octoforge-mcp as an MCP server in one or more AI agents with a single command.

Supported agents:
  codex           OpenAI Codex CLI (codex mcp add)
  claude-code     Claude Code CLI (alias: claude)
  antigravity     Google Antigravity CLI (alias: agy)
  vscode          VS Code / GitHub Copilot CLI (alias: code)
  claude-desktop  Claude Desktop (updates claude_desktop_config.json)
  cursor          Cursor (updates ~/.cursor/mcp.json)
  windsurf        Windsurf (updates ~/.codeium/windsurf/mcp_config.json)

Options:
  --all                   Auto-detect and install into all available agents on this machine
  --token, -t <PAT>       GitHub Fine-grained PAT (or set GITHUB_TOKEN env var; prompted if omitted)
  --owner, -o <owner>     Default GitHub user or org (optional; or set GITHUB_OWNER env var)
  --runs-dir <path>       Custom RUNS_DIR path (optional; defaults to ~/.octoforge-mcp/runs)
  --scope, -s <scope>     Scope for claude-code: user | local | project (default: user)
  --dry-run               Preview actions without modifying any agent configuration
  -h, --help              Show this help message

Examples:
  npx -y octoforge-mcp install codex
  npx -y octoforge-mcp install codex claude-code antigravity --owner AldairBL
  npx -y octoforge-mcp install --all --dry-run
`;
}

export function getJsonConfigPath(
  agent: "claude-desktop" | "cursor" | "windsurf",
  platform: NodeJS.Platform,
  homeDir: string,
  env: NodeJS.ProcessEnv
): string {
  switch (agent) {
    case "claude-desktop": {
      if (platform === "darwin") {
        return path.join(
          homeDir,
          "Library",
          "Application Support",
          "Claude",
          "claude_desktop_config.json"
        );
      }
      if (platform === "win32") {
        const appData =
          env.APPDATA || path.join(homeDir, "AppData", "Roaming");
        return path.join(appData, "Claude", "claude_desktop_config.json");
      }
      const xdgConfig = env.XDG_CONFIG_HOME || path.join(homeDir, ".config");
      return path.join(xdgConfig, "Claude", "claude_desktop_config.json");
    }
    case "cursor":
      return path.join(homeDir, ".cursor", "mcp.json");
    case "windsurf":
      return path.join(homeDir, ".codeium", "windsurf", "mcp_config.json");
  }
}

export function detectInstalledAgents(deps: InstallDeps): AgentName[] {
  const detected: AgentName[] = [];

  if (deps.commandExists("codex")) detected.push("codex");
  if (deps.commandExists("claude")) detected.push("claude-code");
  if (deps.commandExists("agy")) detected.push("antigravity");
  if (deps.commandExists("code")) detected.push("vscode");

  for (const jsonAgent of ["claude-desktop", "cursor", "windsurf"] as const) {
    const cfgPath = getJsonConfigPath(
      jsonAgent,
      deps.platform,
      deps.homeDir,
      deps.env
    );
    if (existsSync(cfgPath) || existsSync(path.dirname(cfgPath))) {
      detected.push(jsonAgent);
    }
  }

  return detected;
}

export async function mergeMcpJsonConfig(
  configPath: string,
  serverEntry: {
    command: string;
    args: string[];
    env: Record<string, string>;
  },
  platform: NodeJS.Platform
): Promise<void> {
  let root: Record<string, unknown> = {};

  if (existsSync(configPath)) {
    const raw = await readFile(configPath, "utf8");
    if (raw.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(
          `Existing config "${configPath}" contains invalid JSON; refusing to overwrite (${err instanceof Error ? err.message : String(err)}).`
        );
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(
          `Existing config "${configPath}" is not a JSON object; refusing to overwrite.`
        );
      }
      root = parsed as Record<string, unknown>;
    }
  }

  const existingServers = root.mcpServers;
  if (
    existingServers !== undefined &&
    (!existingServers ||
      typeof existingServers !== "object" ||
      Array.isArray(existingServers))
  ) {
    throw new Error(
      `Field "mcpServers" in "${configPath}" is not a JSON object; refusing to overwrite.`
    );
  }

  const mcpServers: Record<string, unknown> = {
    ...((existingServers as Record<string, unknown> | undefined) ?? {}),
    "octoforge-mcp": serverEntry,
  };

  const updated = { ...root, mcpServers };

  await mkdir(path.dirname(configPath), { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(updated, null, 2) + "\n", "utf8");
    if (platform !== "win32") {
      await chmod(tmpPath, 0o600);
    }
    await rename(tmpPath, configPath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function buildEnvMap(
  token: string,
  owner?: string,
  runsDir?: string
): Record<string, string> {
  const envMap: Record<string, string> = {
    GITHUB_TOKEN: token,
  };
  if (owner) envMap.GITHUB_OWNER = owner;
  if (runsDir) envMap.RUNS_DIR = runsDir;
  return envMap;
}

function buildMaskedEnvMap(envMap: Record<string, string>): Record<string, string> {
  return {
    ...envMap,
    GITHUB_TOKEN: maskSecret(envMap.GITHUB_TOKEN ?? ""),
  };
}

async function installForSingleAgent(
  agent: AgentName,
  envMap: Record<string, string>,
  scope: "user" | "local" | "project",
  dryRun: boolean,
  deps: InstallDeps
): Promise<InstallOutcome> {
  const maskedEnv = buildMaskedEnvMap(envMap);

  const envPairs = Object.entries(envMap).map(([k, v]) => `${k}=${v}`);
  const maskedPairs = Object.entries(maskedEnv).map(([k, v]) => `${k}=${v}`);

  if (agent === "codex") {
    if (!deps.commandExists("codex")) {
      return {
        agent,
        ok: false,
        detail: `"codex" CLI not found in PATH.`,
      };
    }
    const args = [
      "mcp",
      "add",
      "octoforge-mcp",
      ...envPairs.flatMap((pair) => ["--env", pair]),
      "--",
      "npx",
      "-y",
      "octoforge-mcp",
    ];
    if (dryRun) {
      const preview = [
        "codex",
        "mcp",
        "add",
        "octoforge-mcp",
        ...maskedPairs.flatMap((pair) => ["--env", pair]),
        "--",
        "npx",
        "-y",
        "octoforge-mcp",
      ].join(" ");
      return { agent, ok: true, detail: `[dry-run] ${preview}` };
    }
    // Remove any existing entry first for idempotent updates
    deps.runCommand("codex", ["mcp", "remove", "octoforge-mcp"]);
    const res = deps.runCommand("codex", args);
    if (res.status !== 0) {
      return {
        agent,
        ok: false,
        detail: (res.stderr || res.stdout || res.error?.message || "codex mcp add failed").trim(),
      };
    }
    return { agent, ok: true, detail: "Registered via `codex mcp add`" };
  }

  if (agent === "claude-code") {
    if (!deps.commandExists("claude")) {
      return {
        agent,
        ok: false,
        detail: `"claude" CLI not found in PATH.`,
      };
    }
    const args = [
      "mcp",
      "add",
      "-s",
      scope,
      ...envPairs.flatMap((pair) => ["-e", pair]),
      "octoforge-mcp",
      "--",
      "npx",
      "-y",
      "octoforge-mcp",
    ];
    if (dryRun) {
      const preview = [
        "claude",
        "mcp",
        "add",
        "-s",
        scope,
        ...maskedPairs.flatMap((pair) => ["-e", pair]),
        "octoforge-mcp",
        "--",
        "npx",
        "-y",
        "octoforge-mcp",
      ].join(" ");
      return { agent, ok: true, detail: `[dry-run] ${preview}` };
    }
    // Remove existing entry in same scope for idempotent updates
    deps.runCommand("claude", ["mcp", "remove", "-s", scope, "octoforge-mcp"]);
    const res = deps.runCommand("claude", args);
    if (res.status !== 0) {
      return {
        agent,
        ok: false,
        detail: (res.stderr || res.stdout || res.error?.message || "claude mcp add failed").trim(),
      };
    }
    return {
      agent,
      ok: true,
      detail: `Registered via \`claude mcp add -s ${scope}\``,
    };
  }

  if (agent === "antigravity") {
    if (!deps.commandExists("agy")) {
      return {
        agent,
        ok: false,
        detail: `"agy" CLI not found in PATH.`,
      };
    }
    const args = [
      "mcp",
      "add",
      ...envPairs.flatMap((pair) => ["--env", pair]),
      "octoforge-mcp",
      "--",
      "npx",
      "-y",
      "octoforge-mcp",
    ];
    if (dryRun) {
      const preview = [
        "agy",
        "mcp",
        "add",
        ...maskedPairs.flatMap((pair) => ["--env", pair]),
        "octoforge-mcp",
        "--",
        "npx",
        "-y",
        "octoforge-mcp",
      ].join(" ");
      return { agent, ok: true, detail: `[dry-run] ${preview}` };
    }
    const res = deps.runCommand("agy", args);
    if (res.status !== 0) {
      return {
        agent,
        ok: false,
        detail: (res.stderr || res.stdout || res.error?.message || "agy mcp add failed").trim(),
      };
    }
    return { agent, ok: true, detail: "Registered via `agy mcp add`" };
  }

  if (agent === "vscode") {
    if (!deps.commandExists("code")) {
      return {
        agent,
        ok: false,
        detail: `"code" CLI not found in PATH.`,
      };
    }
    const payload = JSON.stringify({
      name: "octoforge-mcp",
      command: "npx",
      args: ["-y", "octoforge-mcp"],
      env: envMap,
    });
    if (dryRun) {
      const maskedPayload = JSON.stringify({
        name: "octoforge-mcp",
        command: "npx",
        args: ["-y", "octoforge-mcp"],
        env: maskedEnv,
      });
      return {
        agent,
        ok: true,
        detail: `[dry-run] code --add-mcp '${maskedPayload}'`,
      };
    }
    const res = deps.runCommand("code", ["--add-mcp", payload]);
    if (res.status !== 0) {
      return {
        agent,
        ok: false,
        detail: (res.stderr || res.stdout || res.error?.message || "code --add-mcp failed").trim(),
      };
    }
    return { agent, ok: true, detail: "Registered via `code --add-mcp`" };
  }

  // JSON-configured desktop/IDE agents: claude-desktop, cursor, windsurf
  const configPath = getJsonConfigPath(
    agent,
    deps.platform,
    deps.homeDir,
    deps.env
  );
  if (dryRun) {
    return {
      agent,
      ok: true,
      detail: `[dry-run] Would merge octoforge-mcp into ${configPath} (env: ${JSON.stringify(maskedEnv)})`,
    };
  }

  try {
    await mergeMcpJsonConfig(
      configPath,
      {
        command: "npx",
        args: ["-y", "octoforge-mcp"],
        env: envMap,
      },
      deps.platform
    );
    return { agent, ok: true, detail: `Updated ${configPath}` };
  } catch (err) {
    return {
      agent,
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function defaultPromptText(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function defaultPromptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY && typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.setEncoding("utf8");

    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003") {
          // Ctrl+C
          cleanup();
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    const cleanup = () => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(Boolean(wasRaw));
      }
      stdin.pause();
    };

    stdin.on("data", onData);
  });
}

export function createDefaultInstallDeps(): InstallDeps {
  const platform = process.platform;
  const checkCmd = platform === "win32" ? "where" : "which";
  return {
    platform,
    homeDir: os.homedir(),
    env: process.env,
    commandExists: (cmd: string) => {
      const res = spawnSync(checkCmd, [cmd], { stdio: "ignore" });
      return res.status === 0;
    },
    runCommand: (cmd: string, args: string[]) => {
      const res = spawnSync(cmd, args, { encoding: "utf8" });
      return {
        status: res.status,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
        error: res.error,
      };
    },
    log: (msg: string) => process.stdout.write(`${msg}\n`),
    errorLog: (msg: string) => process.stderr.write(`${msg}\n`),
    promptHidden: defaultPromptHidden,
    promptText: defaultPromptText,
    isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  };
}

export async function runInstallCli(
  argv: string[],
  deps: InstallDeps = createDefaultInstallDeps()
): Promise<number> {
  let opts: InstallOptions;
  try {
    opts = parseInstallArgs(argv);
  } catch (err) {
    deps.errorLog(
      `[octoforge-mcp] ${err instanceof Error ? err.message : String(err)}`
    );
    return 1;
  }

  if (opts.help) {
    deps.log(getInstallHelpText());
    return 0;
  }

  let targets = [...opts.targets];
  if (opts.all) {
    const detected = detectInstalledAgents(deps);
    for (const agent of detected) {
      if (!targets.includes(agent)) targets.push(agent);
    }
    if (targets.length === 0) {
      deps.errorLog(
        `[octoforge-mcp] No supported agents were auto-detected. Specify one explicitly: ${SUPPORTED_AGENTS.join(", ")}.`
      );
      return 1;
    }
  }

  if (targets.length === 0) {
    deps.errorLog(
      `[octoforge-mcp] Please specify at least one agent (${SUPPORTED_AGENTS.join(", ")}) or pass --all.`
    );
    deps.errorLog(`Run "octoforge-mcp install --help" for usage.`);
    return 1;
  }

  let token = opts.token?.trim() || deps.env.GITHUB_TOKEN?.trim() || "";
  if (!token) {
    if (opts.dryRun) {
      token = "<GITHUB_TOKEN>";
    } else if (deps.isTTY && deps.promptHidden) {
      token = await deps.promptHidden(
        "Enter your GitHub Fine-grained PAT (GITHUB_TOKEN, hidden): "
      );
    }
  }

  if (!token) {
    deps.errorLog(
      `[octoforge-mcp] GITHUB_TOKEN is required. Pass --token <PAT>, set GITHUB_TOKEN in your environment, or run interactively.`
    );
    return 1;
  }

  let owner = opts.owner?.trim() || deps.env.GITHUB_OWNER?.trim() || undefined;
  if (!owner && !opts.dryRun && deps.isTTY && deps.promptText && !opts.token) {
    const answer = await deps.promptText(
      "Default GitHub owner/org (GITHUB_OWNER, optional — press Enter to skip): "
    );
    if (answer) owner = answer;
  }

  const runsDir = opts.runsDir?.trim() || undefined;
  const envMap = buildEnvMap(token, owner, runsDir);

  deps.log(
    `[octoforge-mcp] ${opts.dryRun ? "Dry-run installing" : "Installing"} for: ${targets.join(", ")}`
  );

  const outcomes: InstallOutcome[] = [];
  for (const agent of targets) {
    const outcome = await installForSingleAgent(
      agent,
      envMap,
      opts.scope,
      opts.dryRun,
      deps
    );
    outcomes.push(outcome);
    const mark = outcome.ok ? "✔" : "✖";
    deps.log(`  ${mark} ${outcome.agent}: ${outcome.detail}`);
  }

  const failed = outcomes.filter((o) => !o.ok);
  if (failed.length > 0) {
    deps.errorLog(
      `[octoforge-mcp] Finished with ${failed.length} error(s) out of ${outcomes.length} target(s).`
    );
    return 1;
  }

  if (!opts.dryRun) {
    deps.log(
      `\nDone! Restart your agent or open a new session to start using octoforge-mcp's 12 GitHub tools.`
    );
  }
  return 0;
}
