import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { ROLES } from "./schema";
import { INVALID_INVITE_CODE, addToOrg, findOrgByInviteCode, newInviteCode } from "./lib/inviteCodes";
import { requireOrgDepartment, requireRole } from "./lib/roles";

/**
 * Called from convex/auth.ts right after a user is created. Throwing here
 * undoes the sign-up, so a wrong invite code never leaves an account behind.
 */
export const ensureProfile = internalMutation({
  args: {
    userId: v.id("users"),
    name: v.string(),
    /** Join this existing organization. */
    inviteCode: v.optional(v.string()),
    /** Create a new organization with this name. */
    orgName: v.optional(v.string()),
  },
  handler: async (ctx, { userId, name, inviteCode, orgName }) => {
    const user = await ctx.db.get(userId);
    if (!user) return;
    if (user.inviteCode !== undefined) await ctx.db.patch(userId, { inviteCode: undefined });

    if (inviteCode?.trim()) {
      const org = await findOrgByInviteCode(ctx, inviteCode);
      if (!org) throw new ConvexError(INVALID_INVITE_CODE);
      await addToOrg(ctx, { userId, orgId: org._id, name });
      return;
    }

    const newOrgName = orgName?.trim();
    if (newOrgName) {
      // Sign-up pages loaded before inviteCode existed send the code as orgName.
      const invitedTo = await findOrgByInviteCode(ctx, newOrgName);
      const orgId =
        invitedTo?._id ??
        (await ctx.db.insert("organizations", { name: newOrgName, inviteCode: newInviteCode() }));
      await addToOrg(ctx, { userId, orgId, name });
      return;
    }

    const existing = await ctx.db
      .query("profiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .first();
    if (!existing) {
      throw new ConvexError("Enter an invite code, or a name for a new organization.");
    }
    if (!user.selectedOrgId) await ctx.db.patch(userId, { selectedOrgId: existing.orgId });
  },
});

export const getMe = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const user = await ctx.db.get(userId);
    if (user === null) return null;

    const profiles = await ctx.db
      .query("profiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    if (profiles.length === 0) return null;

    // Return the profile for the selected org, or the first one.
    const profile =
      (user.selectedOrgId && profiles.find((p) => p.orgId === user.selectedOrgId)) ||
      profiles[0];
    return { ...profile, email: user.email };
  },
});

export const listUsers = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];
    try {
      const profile = await requireRole(ctx, ["admin"]);
      const profiles = await ctx.db
        .query("profiles")
        .withIndex("by_orgId", (q) => q.eq("orgId", profile.orgId))
        .collect();
      return Promise.all(
        profiles.map(async (p) => {
          const user = await ctx.db.get(p.userId);
          return { ...p, email: user?.email };
        }),
      );
    } catch {
      return [];
    }
  },
});

export const setRoleAndDepartment = mutation({
  args: {
    profileId: v.id("profiles"),
    role: ROLES,
    departmentId: v.optional(v.id("departments")),
  },
  handler: async (ctx, { profileId, role, departmentId }) => {
    const admin = await requireRole(ctx, ["admin"]);
    const member = await ctx.db.get(profileId);
    if (!member || member.orgId !== admin.orgId) throw new Error("Team member not found");
    if (departmentId) await requireOrgDepartment(ctx, admin, departmentId);
    await ctx.db.patch(profileId, { role, departmentId });
  },
});
