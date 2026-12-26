import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { findOrgTemplate, requireOrgTemplate, requireRole } from "./lib/roles";

export const listForTemplate = query({
  args: { templateId: v.id("reportTemplates") },
  handler: async (ctx, { templateId }) => {
    const profile = await requireRole(ctx, ["admin", "manager"]);
    if (!(await findOrgTemplate(ctx, profile, templateId))) return [];
    const assignments = await ctx.db
      .query("reportAssignments")
      .withIndex("by_templateId", (q) => q.eq("templateId", templateId))
      .collect();
    return await Promise.all(
      assignments.map(async (a) => {
        const user = await ctx.db.get(a.userId);
        return { ...a, userName: user && "name" in user ? user.name : "Unknown" };
      }),
    );
  },
});

export const assign = mutation({
  args: { templateId: v.id("reportTemplates"), userId: v.id("users") },
  handler: async (ctx, { templateId, userId }) => {
    const profile = await requireRole(ctx, ["admin"]);
    await requireOrgTemplate(ctx, profile, templateId);
    const member = await ctx.db
      .query("profiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .filter((q) => q.eq(q.field("orgId"), profile.orgId))
      .first();
    if (!member) throw new Error("That user isn't a member of this organization");

    const existing = await ctx.db
      .query("reportAssignments")
      .withIndex("by_templateId", (q) => q.eq("templateId", templateId))
      .filter((q) => q.eq(q.field("userId"), userId))
      .unique();
    if (existing) return existing._id;
    return await ctx.db.insert("reportAssignments", { templateId, userId });
  },
});

export const unassign = mutation({
  args: { assignmentId: v.id("reportAssignments") },
  handler: async (ctx, { assignmentId }) => {
    const profile = await requireRole(ctx, ["admin"]);
    const assignment = await ctx.db.get(assignmentId);
    if (!assignment || !(await findOrgTemplate(ctx, profile, assignment.templateId))) {
      throw new Error("Assignment not found");
    }
    await ctx.db.delete(assignmentId);
  },
});
