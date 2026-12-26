import { getAuthUserId } from "@convex-dev/auth/server";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

export type Role = "admin" | "manager" | "employee";

export async function requireProfile(
  ctx: QueryCtx | MutationCtx,
): Promise<Doc<"profiles">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not authenticated");

  const user = await ctx.db.get(userId);
  if (user === null) throw new Error("User record not found");

  const profiles = await ctx.db
    .query("profiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .collect();

  if (profiles.length === 0) throw new Error("No profile for authenticated user");

  // If user has a selected org and a profile for it, return that one.
  if (user.selectedOrgId) {
    const selected = profiles.find((p) => p.orgId === user.selectedOrgId);
    if (selected) return selected;
  }

  // Fall back to the first profile (oldest by creation time).
  return profiles[0];
}

export async function requireRole(
  ctx: QueryCtx | MutationCtx,
  roles: Role[],
): Promise<Doc<"profiles">> {
  const profile = await requireProfile(ctx);
  if (!roles.includes(profile.role)) {
    throw new Error(`Requires role ${roles.join(" or ")}, got ${profile.role}`);
  }
  return profile;
}

/**
 * The organization checks below take the caller's profile and return the
 * document only when it belongs to that profile's organization. An id from
 * another organization looks exactly like one that doesn't exist, so callers
 * can't be used to find out which ids are real.
 */
export async function findOrgDepartment(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  departmentId: Id<"departments">,
): Promise<Doc<"departments"> | null> {
  const department = await ctx.db.get(departmentId);
  return department && department.orgId === profile.orgId ? department : null;
}

export async function findOrgTemplate(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  templateId: Id<"reportTemplates">,
): Promise<Doc<"reportTemplates"> | null> {
  const template = await ctx.db.get(templateId);
  if (!template) return null;
  return (await findOrgDepartment(ctx, profile, template.departmentId)) ? template : null;
}

export async function requireOrgDepartment(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  departmentId: Id<"departments">,
): Promise<Doc<"departments">> {
  const department = await findOrgDepartment(ctx, profile, departmentId);
  if (!department) throw new Error("Department not found");
  return department;
}

export async function requireOrgTemplate(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  templateId: Id<"reportTemplates">,
): Promise<Doc<"reportTemplates">> {
  const template = await findOrgTemplate(ctx, profile, templateId);
  if (!template) throw new Error("Report not found");
  return template;
}

/** Whether someone is one of the people responsible for filing a report. */
export async function isAssignedTo(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  templateId: Id<"reportTemplates">,
): Promise<boolean> {
  const assignment = await ctx.db
    .query("reportAssignments")
    .withIndex("by_templateId", (q) => q.eq("templateId", templateId))
    .filter((q) => q.eq(q.field("userId"), userId))
    .first();
  return assignment !== null;
}
