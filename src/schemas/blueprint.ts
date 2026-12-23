import { z } from "zod";

export const STEP_NAMES = [
  "create_repo",
  "collaborators",
  "labels",
  "milestones",
  "issues",
  "base_files",
  "branch_protection",
  "variables",
] as const;

export type StepName = (typeof STEP_NAMES)[number];

export const RepoConfigSchema = z.object({
  name: z
    .string()
    .min(1, "repo.name is required")
    .max(100, "repo.name must be <= 100 characters")
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "repo.name may only contain letters, numbers, '.', '_', and '-'"
    ),
  description: z.string().optional(),
  private: z.boolean().default(true),
  auto_init: z.boolean().default(true),
  has_issues: z.boolean().default(true),
  has_projects: z.boolean().optional(),
  has_wiki: z.boolean().optional(),
  default_branch: z.string().min(1).optional(),
});

export const CollaboratorSchema = z.object({
  username: z.string().min(1, "collaborator username is required"),
  permission: z.enum(["pull", "push", "admin"]).default("push"),
});

export const LabelSchema = z.object({
  name: z.string().min(1, "label name is required"),
  color: z
    .string()
    .regex(
      /^#?[0-9a-fA-F]{6}$/,
      "label color must be a 6-digit hex string (with or without leading #)"
    )
    .transform((c) => c.replace(/^#/, "").toLowerCase()),
  description: z.string().max(100).optional(),
});

export const MilestoneSchema = z.object({
  title: z.string().min(1, "milestone title is required"),
  description: z.string().optional(),
  due_on: z.string().datetime().optional(),
  state: z.enum(["open", "closed"]).default("open"),
});

export const IssueSchema = z.object({
  title: z.string().min(1, "issue title is required"),
  body: z.string().optional(),
  labels: z.array(z.string().min(1)).optional(),
  assignees: z.array(z.string().min(1)).optional(),
  milestone: z.string().min(1).optional(),
});

export const BaseFileSchema = z.object({
  path: z
    .string()
    .min(1, "base_file path is required")
    .refine(
      (p) => !p.startsWith("/") && !p.includes(".."),
      "base_file path must be a safe relative path without leading '/' or '..'"
    ),
  content: z.string(),
  message: z.string().min(1).optional(),
  branch: z.string().min(1).optional(),
});

export const BranchProtectionRuleSchema = z.object({
  branch: z.string().min(1, "branch_protection.branch is required"),
  required_status_checks: z
    .object({
      strict: z.boolean().default(true),
      contexts: z.array(z.string()).default([]),
    })
    .nullable()
    .default(null),
  enforce_admins: z.boolean().default(false),
  required_pull_request_reviews: z
    .object({
      dismiss_stale_reviews: z.boolean().optional(),
      require_code_owner_reviews: z.boolean().optional(),
      required_approving_review_count: z.number().int().min(0).max(6).optional(),
    })
    .nullable()
    .default(null),
  restrictions: z
    .object({
      users: z.array(z.string()).default([]),
      teams: z.array(z.string()).default([]),
      apps: z.array(z.string()).optional(),
    })
    .nullable()
    .default(null),
});

export const VariableSchema = z.object({
  name: z
    .string()
    .min(1, "variable name is required")
    .regex(
      /^[A-Za-z_][A-Za-z0-9_]*$/,
      "variable name must start with a letter or '_' and contain only alphanumeric characters and '_'"
    ),
  value: z.string(),
});

export const BlueprintSchema = z.object({
  repo: RepoConfigSchema,
  collaborators: z.array(CollaboratorSchema).default([]),
  labels: z.array(LabelSchema).default([]),
  milestones: z.array(MilestoneSchema).default([]),
  issues: z.array(IssueSchema).default([]),
  base_files: z.array(BaseFileSchema).default([]),
  branch_protection: z
    .union([BranchProtectionRuleSchema, z.array(BranchProtectionRuleSchema)])
    .optional(),
  variables: z.array(VariableSchema).default([]),
});

export type Blueprint = z.infer<typeof BlueprintSchema>;
export type BranchProtectionRule = z.infer<typeof BranchProtectionRuleSchema>;

export function normalizeBranchProtection(
  bp: Blueprint["branch_protection"]
): BranchProtectionRule[] {
  if (!bp) return [];
  return Array.isArray(bp) ? bp : [bp];
}

export interface BlueprintValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  blueprint?: Blueprint;
}

function findDuplicates(values: string[], caseInsensitive = true): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const val of values) {
    const key = caseInsensitive ? val.toLowerCase() : val;
    if (seen.has(key)) {
      duplicates.add(val);
    } else {
      seen.add(key);
    }
  }
  return Array.from(duplicates);
}

export function validateBlueprint(raw: unknown): BlueprintValidationResult {
  const parsed = BlueprintSchema.safeParse(raw);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "blueprint";
      return `${path}: ${issue.message}`;
    });
    return { valid: false, errors, warnings: [] };
  }

  const blueprint = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];

  // Duplicate checks
  for (const dup of findDuplicates(
    blueprint.collaborators.map((c) => c.username)
  )) {
    errors.push(`Duplicate collaborator username: "${dup}"`);
  }

  for (const dup of findDuplicates(blueprint.labels.map((l) => l.name))) {
    errors.push(`Duplicate label name: "${dup}"`);
  }

  for (const dup of findDuplicates(blueprint.milestones.map((m) => m.title))) {
    errors.push(`Duplicate milestone title: "${dup}"`);
  }

  for (const dup of findDuplicates(blueprint.issues.map((i) => i.title))) {
    errors.push(`Duplicate issue title: "${dup}"`);
  }

  for (const dup of findDuplicates(blueprint.variables.map((v) => v.name))) {
    errors.push(`Duplicate Actions variable name: "${dup}"`);
  }

  const baseFileKeys = blueprint.base_files.map(
    (f) => `${f.branch ?? "<default>"}:${f.path}`
  );
  for (const dup of findDuplicates(baseFileKeys, false)) {
    errors.push(`Duplicate base_file entry: "${dup}"`);
  }

  const branchProtections = normalizeBranchProtection(
    blueprint.branch_protection
  );
  for (const dup of findDuplicates(
    branchProtections.map((b) => b.branch),
    false
  )) {
    errors.push(`Duplicate branch_protection rule for branch: "${dup}"`);
  }

  // Referential integrity checks
  const labelSet = new Set(blueprint.labels.map((l) => l.name.toLowerCase()));
  const milestoneSet = new Set(
    blueprint.milestones.map((m) => m.title.toLowerCase())
  );
  const collaboratorSet = new Set(
    blueprint.collaborators.map((c) => c.username.toLowerCase())
  );

  for (const issue of blueprint.issues) {
    for (const label of issue.labels ?? []) {
      if (!labelSet.has(label.toLowerCase())) {
        errors.push(
          `Issue "${issue.title}" references undefined label "${label}"`
        );
      }
    }
    if (
      issue.milestone &&
      !milestoneSet.has(issue.milestone.toLowerCase())
    ) {
      errors.push(
        `Issue "${issue.title}" references undefined milestone "${issue.milestone}"`
      );
    }
    for (const assignee of issue.assignees ?? []) {
      if (
        collaboratorSet.size > 0 &&
        !collaboratorSet.has(assignee.toLowerCase())
      ) {
        warnings.push(
          `Issue "${issue.title}" assigns "${assignee}", who is not listed in blueprint.collaborators`
        );
      }
    }
  }

  // Warnings
  if (
    branchProtections.length > 0 &&
    !blueprint.repo.auto_init &&
    blueprint.base_files.length === 0
  ) {
    warnings.push(
      "branch_protection is configured while repo.auto_init is false and base_files is empty; the target branch may not exist yet."
    );
  }

  if (blueprint.issues.length > 0 && blueprint.repo.has_issues === false) {
    warnings.push(
      "Blueprint defines issues while repo.has_issues is false; issue creation may fail."
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    blueprint: errors.length === 0 ? blueprint : undefined,
  };
}
