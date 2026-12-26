import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { INVALID_INVITE_CODE, addToOrg, findOrgByInviteCode, newInviteCode } from "./lib/inviteCodes";
import { requireProfile, requireRole } from "./lib/roles";
import type { Doc } from "./_generated/dataModel";

/** What any member may see of their organization. The invite code is for admins only. */
function publicOrg(org: Doc<"organizations">) {
  return { _id: org._id, _creationTime: org._creationTime, name: org.name };
}

/** Returns the currently active organization for the authenticated user. */
export const getPrimary = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;

    try {
      const profile = await requireProfile(ctx);
      const org = await ctx.db.get(profile.orgId);
      return org ? publicOrg(org) : null;
    } catch {
      return null;
    }
  },
});

/** Returns all organizations the authenticated user belongs to. */
export const listMyOrgs = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return [];

    const profiles = await ctx.db
      .query("profiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();

    const orgs = await Promise.all(profiles.map((p) => ctx.db.get(p.orgId)));
    return orgs
      .filter((o): o is NonNullable<typeof o> => o !== null)
      .map((org) => {
        const profile = profiles.find((p) => p.orgId === org._id)!;
        return { ...publicOrg(org), role: profile.role };
      });
  },
});

/** Sets the active organization for the current user. */
export const switchOrg = mutation({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");

    // Verify the user actually belongs to the target org.
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_orgId", (q) => q.eq("orgId", orgId))
      .filter((q) => q.eq(q.field("userId"), userId))
      .unique();
    if (profile === null) throw new Error("Not a member of that organization");

    await ctx.db.patch(userId, { selectedOrgId: orgId });
  },
});

/** Creates a new organization for the authenticated user and makes them admin. */
export const createOrg = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");

    const user = await ctx.db.get(userId);
    if (!user) throw new Error("User record not found");

    const trimmedName = name.trim();
    if (!trimmedName) throw new Error("Organization name is required");

    const orgId = await ctx.db.insert("organizations", {
      name: trimmedName,
      inviteCode: newInviteCode(),
    });
    await addToOrg(ctx, { userId, orgId, name: user.name ?? user.email ?? "User" });
    return orgId;
  },
});

/** Joins an organization with its invite code. The organization's name is not accepted. */
export const joinOrgByInviteCode = mutation({
  args: { inviteCode: v.string() },
  handler: async (ctx, { inviteCode }) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) throw new Error("Not authenticated");

    const user = await ctx.db.get(userId);
    if (!user) throw new Error("User record not found");

    const org = await findOrgByInviteCode(ctx, inviteCode);
    if (!org) throw new ConvexError(INVALID_INVITE_CODE);

    await addToOrg(ctx, { userId, orgId: org._id, name: user.name ?? user.email ?? "User" });
    return org._id;
  },
});

/**
 * The code to share with new members. `isLegacy` marks an organization still
 * using its id as the code, which every member can see.
 */
export const getInviteCode = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const profile = await requireProfile(ctx);
    if (profile.role !== "admin") return null;
    const org = await ctx.db.get(profile.orgId);
    if (!org) return null;
    return { code: org.inviteCode ?? org._id, isLegacy: org.inviteCode === undefined };
  },
});

/** Replaces the invite code; the old one stops working at once. Members are unaffected. */
export const rotateInviteCode = mutation({
  args: {},
  handler: async (ctx) => {
    const profile = await requireRole(ctx, ["admin"]);
    await ctx.db.patch(profile.orgId, { inviteCode: newInviteCode() });
    return null;
  },
});
