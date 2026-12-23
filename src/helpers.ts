import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface AppConfig {
  githubToken: string;
  defaultOwner?: string;
  runsDir: string;
}

export function resolveOwner(
  ownerArg: string | undefined,
  defaultOwner: string | undefined
): string {
  const resolved = ownerArg?.trim() || defaultOwner?.trim();
  if (!resolved) {
    throw new Error(
      "Missing 'owner' parameter and GITHUB_OWNER environment variable is not set."
    );
  }
  return resolved;
}

export function formatJsonResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function formatTextResult(text: string): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
  };
}

export interface ErrorInfo {
  error: string;
  status?: number;
}

export function extractErrorInfo(err: unknown): ErrorInfo {
  if (err && typeof err === "object") {
    const maybeOctokit = err as {
      message?: unknown;
      status?: unknown;
      response?: { data?: { message?: unknown } };
    };
    const status =
      typeof maybeOctokit.status === "number" ? maybeOctokit.status : undefined;
    const responseMessage =
      typeof maybeOctokit.response?.data?.message === "string"
        ? maybeOctokit.response.data.message
        : undefined;
    const message =
      typeof maybeOctokit.message === "string"
        ? maybeOctokit.message
        : responseMessage ?? "Unknown error";

    return status !== undefined ? { error: message, status } : { error: message };
  }
  return { error: String(err) };
}

export function formatErrorResult(err: unknown): CallToolResult {
  const info = extractErrorInfo(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(info, null, 2),
      },
    ],
  };
}

export function isHttpStatus(err: unknown, targetStatus: number): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    "status" in err &&
    (err as { status?: unknown }).status === targetStatus
  );
}
