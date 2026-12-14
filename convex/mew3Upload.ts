import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { KIND } from "./mew3";
import { periodContaining } from "./lib/periods";
import { submissionScore } from "./lib/scoring";

/**
 * Admin submission of MEW3's daily documents from outside the app
 * (scripts/mew3-upload.mjs), for when someone hands the photos to the platform
 * team instead of uploading them. A document is filed under the report's
 * assignee and read and reconciled like any other. MoneyWise posting for the
 * day is held until `release`, so the figures can be checked first.
 */

const kind = v.union(v.literal("guestRegister"), v.literal("receipts"), v.literal("deposits"));
const VALIDATORS = { guestRegister: "mew3GuestRegister", receipts: "mew3Receipts", deposits: "mew3Deposits" } as const;

async function automation(ctx: QueryCtx): Promise<Doc<"automations">> {
  const found = (await ctx.db.query("automations").collect()).filter((a) => a.enabled && a.kind === KIND);
  if (found.length !== 1) throw new Error(found.length ? "More than one organization has the MEW3 reconciliation enabled." : "The MEW3 reconciliation is not enabled.");
  return found[0];
}

/** Where a day's document would go and what is already there. */
async function target(ctx: QueryCtx, orgId: Doc<"automations">["orgId"], which: keyof typeof VALIDATORS, date: string) {
  const departments = await ctx.db.query("departments").withIndex("by_orgId", (q) => q.eq("orgId", orgId)).collect();
  let template: Doc<"reportTemplates"> | undefined;
  for (const d of departments) {
    const templates = await ctx.db.query("reportTemplates").withIndex("by_departmentId", (q) => q.eq("departmentId", d._id)).collect();
    template ??= templates.find((t) => t.validatorKey === VALIDATORS[which]);
  }
  if (!template) throw new Error(`No MEW3 report for ${which}.`);
  const day = Date.parse(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(day)) throw new Error("date must be YYYY-MM-DD");
  if (day > Date.now() + 12 * 3600_000) throw new Error(`${date} is in the future.`);
  const period = periodContaining(template, day);
  const submission = await ctx.db
    .query("submissions")
    .withIndex("by_templateId_periodLabel", (q) => q.eq("templateId", template._id).eq("periodLabel", period.periodLabel))
    .first();
  const files = submission ? await ctx.db.query("submissionFiles").withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id)).collect() : [];
  const assignment = await ctx.db.query("reportAssignments").withIndex("by_templateId", (q) => q.eq("templateId", template._id)).first();
  const userId = submission?.userId ?? assignment?.userId;
  if (!userId) throw new Error(`Nobody is assigned to ${template.name}.`);
  const profile = await ctx.db.query("profiles").withIndex("by_userId", (q) => q.eq("userId", userId)).first();
  return { template, period, submission, files, userId, filedAs: profile?.name ?? "Unknown" };
}

export const plan = internalQuery({
  args: { date: v.string() },
  handler: async (ctx, { date }) => {
    const { orgId } = await automation(ctx);
    const out = [];
    for (const which of ["guestRegister", "receipts", "deposits"] as const) {
      const t = await target(ctx, orgId, which, date);
      out.push({ kind: which, report: t.template.name, filedAs: t.filedAs, submissionId: t.submission?._id ?? null, status: t.submission?.status ?? "not started", files: t.files.map((f) => f.fileName) });
    }
    return out;
  },
});

export const uploadUrl = internalMutation({
  args: {},
  handler: async (ctx) => await ctx.storage.generateUploadUrl(),
});

export const submit = internalMutation({
  args: {
    date: v.string(),
    kind,
    files: v.array(v.object({ storageId: v.id("_storage"), fileName: v.string(), fileType: v.union(v.literal("pdf"), v.literal("jpg"), v.literal("png")) })),
    /** Add to the files already there (a second page); without it a submitted day is refused. */
    append: v.optional(v.boolean()),
  },
  handler: async (ctx, { date, kind: which, files, append }) => {
    if (!files.length) throw new Error("No files");
    const a = await automation(ctx);
    const t = await target(ctx, a.orgId, which, date);
    if (t.files.length && !append) throw new Error(`${t.template.name} for ${date} already has ${t.files.length} file(s). Use --append to add to them.`);

    // Held before validation runs, so nothing reaches MoneyWise ahead of the check.
    const config = readConfig(a.config);
    await ctx.db.patch(a._id, { config: JSON.stringify({ ...config, heldDates: [...new Set([...heldDates(config), date])] }) });

    const submissionId =
      t.submission?._id ??
      (await ctx.db.insert("submissions", {
        templateId: t.template._id,
        userId: t.userId,
        periodLabel: t.period.periodLabel,
        periodStart: t.period.periodStart,
        periodEnd: t.period.periodEnd,
        dueAt: t.period.dueAt,
        status: "pending",
      }));
    const label = t.template.requiredFiles[0].label;
    for (const f of files) await ctx.db.insert("submissionFiles", { submissionId, label, ...f });

    // Adding a page leaves the original submission time, and so its score, as it was.
    if (!t.files.length) {
      const now = Date.now();
      const dueAt = t.submission?.dueAt ?? t.period.dueAt;
      const status = now <= dueAt ? "submitted" : "late";
      await ctx.db.patch(submissionId, { submittedAt: now, status, submissionScore: submissionScore({ status, dueAt, submittedAt: now }) });
    }
    await ctx.scheduler.runAfter(0, internal.validationRunner.runValidation, { submissionId, triggerAutomations: true });
    return { submissionId, report: t.template.name, filedAs: t.filedAs };
  },
});

function readConfig(config: string | undefined): Record<string, unknown> {
  try {
    return JSON.parse(config ?? "{}");
  } catch {
    return {};
  }
}

const heldDates = (config: Record<string, unknown>): string[] => (Array.isArray(config.heldDates) ? (config.heldDates as string[]) : []);

export const isHeld = internalQuery({
  args: { orgId: v.id("organizations"), date: v.string() },
  handler: async (ctx, { orgId, date }) => {
    const all = await ctx.db.query("automations").withIndex("by_orgId", (q) => q.eq("orgId", orgId)).collect();
    return all.some((a) => a.kind === KIND && heldDates(readConfig(a.config)).includes(date));
  },
});

export const unhold = internalMutation({
  args: { date: v.string() },
  handler: async (ctx, { date }) => {
    const a = await automation(ctx);
    const config = readConfig(a.config);
    await ctx.db.patch(a._id, { config: JSON.stringify({ ...config, heldDates: heldDates(config).filter((d) => d !== date) }) });
    return a.orgId;
  },
});

/** Lets a checked day go to MoneyWise: sales (posted when auto-post is on) and proof-of-deposit lines. */
export const release = internalAction({
  args: { date: v.string() },
  handler: async (ctx, { date }): Promise<void> => {
    const orgId = await ctx.runMutation(internal.mew3Upload.unhold, { date });
    await ctx.runAction(internal.mew3Sales.prepareDay, { orgId, date });
    await ctx.runAction(internal.mew3Push.pushDeposits, { orgId, date });
  },
});
