import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

export const INVALID_INVITE_CODE =
  "That invite code isn't valid. Ask your admin for the current one.";

/** Long and random, so it can't be guessed. People paste it rather than type it. */
export function newInviteCode(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/**
 * The organization an invite code lets someone into, or null. Never matches on
 * the organization's name, which outsiders know.
 *
 * Organizations created before codes existed handed out their id instead. That
 * keeps working only until an admin generates a real code on the Team page.
 */
export async function findOrgByInviteCode(
  ctx: MutationCtx,
  code: string,
): Promise<Doc<"organizations"> | null> {
  const trimmed = code.trim();
  if (!trimmed) return null;

  const byCode = await ctx.db
    .query("organizations")
    .withIndex("by_inviteCode", (q) => q.eq("inviteCode", trimmed))
    .unique();
  if (byCode) return byCode;

  const legacyId = ctx.db.normalizeId("organizations", trimmed);
  const byId = legacyId ? await ctx.db.get(legacyId) : null;
  return byId && byId.inviteCode === undefined ? byId : null;
}

/** Adds someone to an organization (a no-op if they're in it) and makes it their active one. */
export async function addToOrg(
  ctx: MutationCtx,
  { userId, orgId, name }: { userId: Id<"users">; orgId: Id<"organizations">; name: string },
): Promise<void> {
  const members = await ctx.db
    .query("profiles")
    .withIndex("by_orgId", (q) => q.eq("orgId", orgId))
    .collect();
  if (!members.some((p) => p.userId === userId)) {
    // Whoever sets an organization up runs it; everyone after that starts as an employee.
    const role = members.length === 0 ? "admin" : "employee";
    await ctx.db.insert("profiles", { userId, orgId, role, name });
  }
  await ctx.db.patch(userId, { selectedOrgId: orgId });
}
