import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  maskSecret,
  mergeMcpJsonConfig,
  parseInstallArgs,
  runInstallCli,
  type InstallDeps,
} from "../src/install.js";

describe("octoforge-mcp install CLI", () => {
  it("parses targets, aliases, and flags properly", () => {
    const opts = parseInstallArgs([
      "codex",
      "claude",
      "agy",
      "code",
      "codex",
      "--owner",
      "AldairBL",
      "--token=github_pat_1234567890",
      "--scope=local",
      "--dry-run",
    ]);

    assert.deepEqual(opts.targets, [
      "codex",
      "claude-code",
      "antigravity",
      "vscode",
    ]);
    assert.equal(opts.owner, "AldairBL");
    assert.equal(opts.token, "github_pat_1234567890");
    assert.equal(opts.scope, "local");
    assert.equal(opts.dryRun, true);
    assert.equal(opts.all, false);
  });

  it("rejects unknown agents and invalid scopes", () => {
    assert.throws(() => parseInstallArgs(["unknown-agent"]), /Unknown agent/);
    assert.throws(
      () => parseInstallArgs(["claude", "--scope", "global"]),
      /Invalid --scope/
    );
  });

  it("merges MCP JSON config atomically while preserving existing servers and enforcing 0600 permissions", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "octoforge-install-json-"));
    const cfgPath = path.join(tmp, ".cursor", "mcp.json");

    try {
      await mkdir(path.dirname(cfgPath), { recursive: true });
      await writeFile(
        cfgPath,
        JSON.stringify(
          {
            theme: "dark",
            mcpServers: {
              "other-mcp": { command: "npx", args: ["-y", "other-mcp"] },
            },
          },
          null,
          2
        ),
        "utf8"
      );

      await mergeMcpJsonConfig(
        cfgPath,
        {
          command: "npx",
          args: ["-y", "octoforge-mcp"],
          env: { GITHUB_TOKEN: "ghp_secret_12345", GITHUB_OWNER: "AldairBL" },
        },
        "linux"
      );

      const content = JSON.parse(await readFile(cfgPath, "utf8"));
      assert.equal(content.theme, "dark");
      assert.deepEqual(content.mcpServers["other-mcp"], {
        command: "npx",
        args: ["-y", "other-mcp"],
      });
      assert.deepEqual(content.mcpServers["octoforge-mcp"], {
        command: "npx",
        args: ["-y", "octoforge-mcp"],
        env: { GITHUB_TOKEN: "ghp_secret_12345", GITHUB_OWNER: "AldairBL" },
      });

      if (process.platform !== "win32") {
        const mode = (await stat(cfgPath)).mode & 0o777;
        assert.equal(mode, 0o600);
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite malformed JSON config files", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "octoforge-bad-json-"));
    const cfgPath = path.join(tmp, "mcp.json");
    try {
      await writeFile(cfgPath, "{ invalid json", "utf8");
      await assert.rejects(
        () =>
          mergeMcpJsonConfig(
            cfgPath,
            { command: "npx", args: ["-y", "octoforge-mcp"], env: { GITHUB_TOKEN: "x" } },
            "linux"
          ),
        /invalid JSON/
      );
      assert.equal(await readFile(cfgPath, "utf8"), "{ invalid json");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("invokes native CLI commands for codex, claude-code, antigravity, and vscode", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "octoforge-cli-mock-"));
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const logs: string[] = [];
    const errors: string[] = [];

    const deps: InstallDeps = {
      platform: "linux",
      homeDir: tmp,
      env: {},
      commandExists: (cmd) => ["codex", "claude", "agy", "code"].includes(cmd),
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        return { status: 0, stdout: "", stderr: "" };
      },
      log: (m) => logs.push(m),
      errorLog: (m) => errors.push(m),
      isTTY: false,
    };

    try {
      const exitCode = await runInstallCli(
        [
          "codex",
          "claude-code",
          "antigravity",
          "vscode",
          "--token",
          "github_pat_SUPER_SECRET_TOKEN",
          "--owner",
          "AldairBL",
        ],
        deps
      );

      assert.equal(exitCode, 0);
      assert.equal(errors.length, 0);

      // Ensure raw secret was never printed to logs
      assert.ok(
        !logs.join("\n").includes("github_pat_SUPER_SECRET_TOKEN"),
        "Raw GITHUB_TOKEN must never be logged"
      );

      assert.ok(
        calls.some(
          (c) =>
            c.cmd === "codex" &&
            c.args[0] === "mcp" &&
            c.args[1] === "add" &&
            c.args.includes("octoforge-mcp")
        )
      );
      assert.ok(
        calls.some(
          (c) =>
            c.cmd === "claude" &&
            c.args[0] === "mcp" &&
            c.args[1] === "add" &&
            c.args[2] === "octoforge-mcp" &&
            c.args.indexOf("octoforge-mcp") < c.args.indexOf("-e") &&
            c.args.includes("-s") &&
            c.args.includes("user")
        )
      );
      assert.ok(
        calls.some(
          (c) =>
            c.cmd === "agy" &&
            c.args[0] === "mcp" &&
            c.args[1] === "add" &&
            c.args.includes("octoforge-mcp")
        )
      );
      assert.ok(
        calls.some((c) => c.cmd === "code" && c.args[0] === "--add-mcp")
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("auto-detects installed agents with --all and redacts secrets in --dry-run", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "octoforge-detect-"));
    const logs: string[] = [];
    const errors: string[] = [];
    const secret = "github_pat_9876543210ABCDEF";

    try {
      // Simulate cursor directory existing
      await mkdir(path.join(tmp, ".cursor"), { recursive: true });

      const deps: InstallDeps = {
        platform: "linux",
        homeDir: tmp,
        env: { GITHUB_TOKEN: secret, GITHUB_OWNER: "AldairBL" },
        commandExists: (cmd) => cmd === "codex",
        runCommand: () => {
          throw new Error("Should not execute commands during --dry-run");
        },
        log: (m) => logs.push(m),
        errorLog: (m) => errors.push(m),
        isTTY: false,
      };

      const exitCode = await runInstallCli(["--all", "--dry-run"], deps);
      assert.equal(exitCode, 0);
      assert.equal(errors.length, 0);

      const output = logs.join("\n");
      assert.match(output, /codex/);
      assert.match(output, /cursor/);
      assert.ok(!output.includes(secret), "Dry-run output must redact secret");
      assert.ok(output.includes(maskSecret(secret)));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("prompts interactively for token when TTY and no --token/env is provided", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "octoforge-tty-"));
    const logs: string[] = [];

    const deps: InstallDeps = {
      platform: "linux",
      homeDir: tmp,
      env: {},
      commandExists: () => false,
      runCommand: () => ({ status: 0, stdout: "", stderr: "" }),
      log: (m) => logs.push(m),
      errorLog: () => {},
      promptHidden: async () => "ghp_prompted_token_999",
      promptText: async () => "AldairBL",
      isTTY: true,
    };

    try {
      const exitCode = await runInstallCli(["cursor"], deps);
      assert.equal(exitCode, 0);

      const cfg = JSON.parse(
        await readFile(path.join(tmp, ".cursor", "mcp.json"), "utf8")
      );
      assert.equal(
        cfg.mcpServers["octoforge-mcp"].env.GITHUB_TOKEN,
        "ghp_prompted_token_999"
      );
      assert.equal(
        cfg.mcpServers["octoforge-mcp"].env.GITHUB_OWNER,
        "AldairBL"
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
