import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { STEP_NAMES, type Blueprint, type StepName } from "./schemas/blueprint.js";

export type StepStatus = "pending" | "completed" | "failed";

export interface StepState {
  status: StepStatus;
  error?: string;
  evidence?: unknown;
}

export interface ProvisionState {
  run_id: string;
  repo: string;
  owner: string;
  created_at: string;
  updated_at: string;
  blueprint: Blueprint;
  steps: Record<StepName, StepState>;
}

const SAFE_RUN_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export function assertSafeRunId(runId: string): void {
  if (!SAFE_RUN_ID_REGEX.test(runId)) {
    throw new Error(
      `Invalid run_id "${runId}". Only alphanumeric characters, '.', '_' and '-' are allowed.`
    );
  }
}

export function getRunFilePath(runsDir: string, runId: string): string {
  assertSafeRunId(runId);
  return path.join(runsDir, `${runId}.json`);
}

export function createInitialState(params: {
  run_id: string;
  repo: string;
  owner: string;
  blueprint: Blueprint;
}): ProvisionState {
  assertSafeRunId(params.run_id);
  const now = new Date().toISOString();
  const steps = {} as Record<StepName, StepState>;
  for (const stepName of STEP_NAMES) {
    steps[stepName] = { status: "pending" };
  }
  return {
    run_id: params.run_id,
    repo: params.repo,
    owner: params.owner,
    created_at: now,
    updated_at: now,
    blueprint: params.blueprint,
    steps,
  };
}

export async function saveRunState(
  runsDir: string,
  state: ProvisionState
): Promise<void> {
  assertSafeRunId(state.run_id);
  await mkdir(runsDir, { recursive: true });
  state.updated_at = new Date().toISOString();

  const filePath = getRunFilePath(runsDir, state.run_id);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

  try {
    await writeFile(tmpPath, JSON.stringify(state, null, 2), "utf8");
    await rename(tmpPath, filePath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

export async function loadRunState(
  runsDir: string,
  runId: string
): Promise<ProvisionState | null> {
  const filePath = getRunFilePath(runsDir, runId);
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as ProvisionState;
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "ENOENT"
    ) {
      return null;
    }
    throw err;
  }
}

export async function findLatestRunByRepo(
  runsDir: string,
  repo: string,
  owner?: string
): Promise<ProvisionState | null> {
  let entries: string[];
  try {
    entries = await readdir(runsDir);
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: unknown }).code === "ENOENT"
    ) {
      return null;
    }
    throw err;
  }

  let latest: ProvisionState | null = null;
  for (const entry of entries) {
    if (!entry.endsWith(".json")) continue;
    const fullPath = path.join(runsDir, entry);
    try {
      const raw = await readFile(fullPath, "utf8");
      const parsed = JSON.parse(raw) as ProvisionState;
      if (parsed.repo !== repo) continue;
      if (owner && parsed.owner !== owner) continue;

      if (
        !latest ||
        Date.parse(parsed.updated_at || parsed.created_at) >
          Date.parse(latest.updated_at || latest.created_at)
      ) {
        latest = parsed;
      }
    } catch {
      // Skip malformed files
    }
  }

  return latest;
}

export function computeOverallStatus(
  steps: Record<StepName, StepState>
): "completed" | "failed" | "in_progress" | "pending" {
  const statuses = STEP_NAMES.map((name) => steps[name]?.status ?? "pending");
  if (statuses.every((s) => s === "completed")) return "completed";
  if (statuses.some((s) => s === "failed")) return "failed";
  if (statuses.some((s) => s === "completed")) return "in_progress";
  return "pending";
}
