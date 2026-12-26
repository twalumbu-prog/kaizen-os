import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { CHECKLIST_STATUS, FILE_TYPE } from "./schema";
import { findOrgTemplate, isAssignedTo, requireOrgTemplate, requireProfile, requireRole } from "./lib/roles";
import { boundsForDueAt, currentPeriod, isExcludedDay, nextPeriod, periodContaining } from "./lib/periods";
import type { PeriodBounds } from "./lib/periods";
import { finalReportScore, submissionScore as computeSubmissionScore } from "./lib/scoring";
import { getMaxPossibleScore } from "./validators/registry";

function isShared(template: Doc<"reportTemplates">): boolean {
  return template.sharingMode === "shared";
}

/** "Shared · A, B, C" for an overseer looking at a shared report's one row. */
function sharedAssigneeLabel(
  responsible: Id<"users">[],
  nameByUserId: Map<Id<"users">, string>,
): string {
  if (responsible.length === 0) return "Shared · nobody assigned";
  return `Shared · ${responsible.map((id) => nameByUserId.get(id) ?? "Unknown").join(", ")}`;
}

/**
 * Reports an enabled automation files on the organization's behalf, keyed to
 * the automation's name. They have no human assignees by design, so the
 * calendar and timeline use this to show them as automated, not unassigned.
 */
async function automatedTemplates(
  ctx: QueryCtx,
  orgId: Id<"organizations">,
): Promise<Map<Id<"reportTemplates">, string>> {
  const automations = await ctx.db
    .query("automations")
    .withIndex("by_orgId", (q) => q.eq("orgId", orgId))
    .collect();
  const owners = new Map<Id<"reportTemplates">, string>();
  for (const a of automations) {
    if (a.enabled && a.outputTemplateId) owners.set(a.outputTemplateId, a.name);
  }
  return owners;
}

const automationLabel = (name: string) => `Automation · ${name}`;

/**
 * Walks forward from the caller's most recent submission (or, if they have
 * none yet, from when they were assigned the report) inserting `"missing"`
 * rows for any period whose due date has already passed with nothing
 * submitted. Called both lazily (when an employee opens the upload page) and
 * proactively (daily cron in convex/crons.ts) so gaps surface either way.
 *
 * For a "shared" report (one submission covers everyone responsible, e.g. a
 * single NAPSA receipt), this considers every assignee's submissions rather
 * than just the caller's — otherwise every assignee would each get their own
 * "missing" row for a period a teammate already filed.
 */
async function backfillMissingPeriods(
  ctx: MutationCtx,
  template: Doc<"reportTemplates">,
  userId: Id<"users">,
): Promise<boolean> {
  const shared = isShared(template);
  const existing = await ctx.db
    .query("submissions")
    .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
    .order("desc")
    .take(400);
  const relevant = shared ? existing : existing.filter((s) => s.userId === userId);

  // Anchor to the *earliest* thing that could owe a period — an assignment or
  // an existing submission — so the walk below can fill a gap sitting between
  // two existing submissions, not just extend forward from the most recent one.
  let anchorStart: number;
  if (shared) {
    const assignments = await ctx.db
      .query("reportAssignments")
      .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
      .collect();
    if (assignments.length === 0) return false; // nobody assigned, nothing to backfill
    anchorStart = Math.min(...assignments.map((a) => a._creationTime));
  } else {
    const assignment = await ctx.db
      .query("reportAssignments")
      .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
      .filter((q) => q.eq(q.field("userId"), userId))
      .unique();
    if (!assignment) return false; // not assigned, nothing to backfill
    anchorStart = assignment._creationTime;
  }
  if (relevant.length > 0) {
    anchorStart = Math.min(anchorStart, Math.min(...relevant.map((s) => s.periodStart)));
  }

  const existingLabels = new Set(relevant.map((s) => s.periodLabel));
  let cursor = periodContaining(template, anchorStart);
  const now = Date.now();
  let inserted = false;
  let guard = 0;

  while (cursor.dueAt < now && guard < 366) {
    if (!existingLabels.has(cursor.periodLabel) && !isExcludedDay(new Date(cursor.periodStart), template)) {
      // Point-check immediately before inserting, on the exact (template, period)
      // index — closes the race window where two concurrent callers (e.g. two
      // assignees opening the report around the same time) both see the period
      // as missing and would otherwise both insert a placeholder for it.
      const alreadyExists = await ctx.db
        .query("submissions")
        .withIndex("by_templateId_periodLabel", (q) =>
          q.eq("templateId", template._id).eq("periodLabel", cursor.periodLabel),
        )
        .first();
      if (!alreadyExists) {
        await ctx.db.insert("submissions", {
          templateId: template._id,
          userId,
          periodLabel: cursor.periodLabel,
          periodStart: cursor.periodStart,
          periodEnd: cursor.periodEnd,
          dueAt: cursor.dueAt,
          status: "missing",
        });
        inserted = true;
      }
    }
    cursor = nextPeriod(template, cursor);
    guard++;
  }

  return inserted;
}

/** Loads everything the Node-runtime validation action needs in one query. */
export const loadForValidation = internalQuery({
  args: { submissionId: v.id("submissions") },
  handler: async (ctx, { submissionId }) => {
    const submission = await ctx.db.get(submissionId);
    if (!submission) return null;
    const template = await ctx.db.get(submission.templateId);
    if (!template) return null;
    const files = await ctx.db
      .query("submissionFiles")
      .withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId))
      .collect();

    // Expected opening balance rolls forward from the most recent prior
    // period (for this report, any employee) that has a validated closing
    // balance recorded — this naturally skips over "missing" gap periods,
    // which never have one. Falls back to the admin-seeded starting balance
    // for the very first period.
    const priorSubmissions = await ctx.db
      .query("submissions")
      .withIndex("by_templateId", (q) => q.eq("templateId", submission.templateId))
      .order("desc")
      .take(400);
    const prior = priorSubmissions
      .filter(
        (s) =>
          s._id !== submissionId &&
          s.periodEnd < submission.periodStart &&
          s.bankClosingBalance !== undefined,
      )
      .sort((a, b) => {
        // Sort by periodEnd descending
        if (b.periodEnd !== a.periodEnd) {
          return b.periodEnd - a.periodEnd;
        }
        // If there are multiple submissions for the same period (e.g. from different users or duplicates),
        // prefer the current user's submission.
        if (b.userId === submission.userId && a.userId !== submission.userId) return 1;
        if (a.userId === submission.userId && b.userId !== submission.userId) return -1;
        // Otherwise, prefer the submission with the highest score
        return (b.finalScore ?? 0) - (a.finalScore ?? 0);
      })[0];
    const expectedOpeningBalance = prior?.bankClosingBalance ?? template.startingBalance ?? null;

    // The org owns the AI integration the validator may need, and is reached
    // through the template's department.
    const department = await ctx.db.get(template.departmentId);

    return {
      submission,
      template,
      files,
      expectedOpeningBalance,
      orgId: department?.orgId ?? null,
    };
  },
});

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireProfile(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Finds the existing submission for `bounds`' period, or creates a pending
 * one. For a "shared" report, the whole team's period has exactly one
 * submission (whoever gets there first "owns" the row, but anyone assigned
 * may act on it — see assertCanActOnSubmission) rather than one per assignee.
 */
async function getOrCreateSubmissionForBounds(
  ctx: MutationCtx,
  template: Doc<"reportTemplates">,
  userId: Id<"users">,
  bounds: PeriodBounds,
): Promise<Id<"submissions">> {
  const byPeriod = ctx.db
    .query("submissions")
    .withIndex("by_templateId_periodLabel", (q) =>
      q.eq("templateId", template._id).eq("periodLabel", bounds.periodLabel),
    );
  const existing = isShared(template)
    ? await byPeriod.first()
    : await byPeriod.filter((q) => q.eq(q.field("userId"), userId)).unique();
  if (existing) return existing._id;

  return await ctx.db.insert("submissions", {
    templateId: template._id,
    userId,
    periodLabel: bounds.periodLabel,
    periodStart: bounds.periodStart,
    periodEnd: bounds.periodEnd,
    dueAt: bounds.dueAt,
    status: "pending",
  });
}

/** Ensures a submission row exists for the current period, for the calling user. */
export const getOrCreateCurrentSubmission = mutation({
  args: { templateId: v.id("reportTemplates") },
  handler: async (ctx, { templateId }) => {
    const profile = await requireProfile(ctx);
    const template = await requireOrgTemplate(ctx, profile, templateId);

    const inserted = await backfillMissingPeriods(ctx, template, profile.userId);
    if (inserted) {
      await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
        departmentId: template.departmentId,
      });
    }

    return getOrCreateSubmissionForBounds(ctx, template, profile.userId, currentPeriod(template));
  },
});

/** Same as getOrCreateCurrentSubmission, but for an arbitrary (past or future) due date — used by the calendar. */
export const getOrCreateSubmissionForDueDate = mutation({
  args: { templateId: v.id("reportTemplates"), dueAt: v.number() },
  handler: async (ctx, { templateId, dueAt }) => {
    const profile = await requireProfile(ctx);
    const template = await requireOrgTemplate(ctx, profile, templateId);

    const inserted = await backfillMissingPeriods(ctx, template, profile.userId);
    if (inserted) {
      await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
        departmentId: template.departmentId,
      });
    }

    const bounds = boundsForDueAt(template, dueAt);
    return getOrCreateSubmissionForBounds(ctx, template, profile.userId, bounds);
  },
});

/** Proactive gap detection: runs daily via convex/crons.ts across every assignment. */
export const backfillAllMissingSubmissions = internalMutation({
  args: {},
  handler: async (ctx) => {
    const templates = await ctx.db.query("reportTemplates").collect();
    for (const template of templates) {
      const assignments = await ctx.db
        .query("reportAssignments")
        .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
        .collect();
      let anyInserted = false;
      for (const assignment of assignments) {
        try {
          const inserted = await backfillMissingPeriods(ctx, template, assignment.userId);
          anyInserted = anyInserted || inserted;
        } catch (err) {
          // A misconfigured report (e.g. "cycle" cadence with no cycle settings)
          // must not stop the nightly sweep for every other report.
          console.error(
            `[backfill] Skipped "${template.name}" (${template._id}):`,
            err instanceof Error ? err.message : err,
          );
        }
      }
      if (anyInserted) {
        await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
          departmentId: template.departmentId,
        });
      }
    }
  },
});

/**
 * Nobody may act on another organization's submission, whatever their role.
 * Within the organization, admins/managers are unrestricted, and an employee
 * may act on a submission that isn't theirs when the report is "shared" and
 * they're one of the assignees — e.g. any of the people responsible for filing
 * NAPSA can submit the one receipt on the team's behalf.
 */
export async function assertCanActOnSubmission(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  submission: Doc<"submissions">,
  action: string,
): Promise<void> {
  const template = await findOrgTemplate(ctx, profile, submission.templateId);
  if (!template) throw new Error("Submission not found");
  if (profile.role !== "employee" || submission.userId === profile.userId) return;
  if (isShared(template) && (await isAssignedTo(ctx, profile.userId, template._id))) return;

  throw new Error(`You can only ${action} your own reports`);
}

/**
 * Lets an action check its caller before it does anything: actions can't read
 * the database themselves. Returns the submission and its report.
 */
export const authorizeSubmission = internalQuery({
  args: { submissionId: v.id("submissions"), action: v.string() },
  handler: async (ctx, { submissionId, action }) => {
    const profile = await requireProfile(ctx);
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, action);
    const template = await requireOrgTemplate(ctx, profile, submission.templateId);
    return {
      profile,
      submission,
      template,
      isAssigned: await isAssignedTo(ctx, profile.userId, template._id),
    };
  },
});

/**
 * Marks one period of a report as skipped — there was nothing to file (no
 * activity), as opposed to someone forgetting. Only reports an admin has
 * flagged `allowSkip` accept this. A skipped period shows blue on the calendar
 * and is left out of missing counts and scores. Uploading a file against it
 * later simply turns it into a normal submission.
 *
 * `userId` lets an admin/manager skip a period on someone else's behalf; it is
 * ignored for a shared report, whose one row belongs to the whole team.
 */
export const skipPeriod = mutation({
  args: {
    templateId: v.id("reportTemplates"),
    dueAt: v.number(),
    userId: v.optional(v.id("users")),
  },
  handler: async (ctx, { templateId, dueAt, userId }) => {
    const profile = await requireProfile(ctx);
    const template = await requireOrgTemplate(ctx, profile, templateId);
    if (!template.allowSkip) throw new Error("This report cannot be skipped");

    const bounds = boundsForDueAt(template, dueAt);
    const owner = userId ?? profile.userId;
    if (owner !== profile.userId && profile.role === "employee") {
      throw new Error("You can only skip your own reports");
    }
    if (owner !== profile.userId) {
      const member = await ctx.db
        .query("profiles")
        .withIndex("by_userId", (q) => q.eq("userId", owner))
        .filter((q) => q.eq(q.field("orgId"), profile.orgId))
        .first();
      if (!member) throw new Error("That user isn't a member of this organization");
    }

    const byPeriod = ctx.db
      .query("submissions")
      .withIndex("by_templateId_periodLabel", (q) =>
        q.eq("templateId", templateId).eq("periodLabel", bounds.periodLabel),
      );
    const existing = isShared(template)
      ? await byPeriod.first()
      : await byPeriod.filter((q) => q.eq(q.field("userId"), owner)).first();

    let submissionId: Id<"submissions">;
    if (existing) {
      await assertCanActOnSubmission(ctx, profile, existing, "skip");
      if (existing.status === "submitted" || existing.status === "late") {
        throw new Error("This report has already been submitted");
      }
      submissionId = existing._id;
      await ctx.db.patch(existing._id, {
        status: "skipped",
        submittedAt: undefined,
        submissionScore: undefined,
        finalScore: undefined,
      });
    } else {
      if (isShared(template) && profile.role === "employee") {
        if (!(await isAssignedTo(ctx, profile.userId, templateId))) {
          throw new Error("You can only skip your own reports");
        }
      }
      submissionId = await ctx.db.insert("submissions", {
        templateId,
        userId: owner,
        periodLabel: bounds.periodLabel,
        periodStart: bounds.periodStart,
        periodEnd: bounds.periodEnd,
        dueAt: bounds.dueAt,
        status: "skipped",
      });
    }

    await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
      departmentId: template.departmentId,
    });
    return submissionId;
  },
});

/** Reverses a skip: the period goes back to pending (or missing, if it is already overdue). */
export const unskipPeriod = mutation({
  args: { submissionId: v.id("submissions") },
  handler: async (ctx, { submissionId }) => {
    const profile = await requireProfile(ctx);
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "change");
    if (submission.status !== "skipped") throw new Error("This period is not skipped");

    await ctx.db.patch(submissionId, {
      status: Date.now() <= submission.dueAt ? "pending" : "missing",
    });

    const template = await ctx.db.get(submission.templateId);
    if (template) {
      await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
        departmentId: template.departmentId,
      });
    }
    return null;
  },
});

export const submitReport = mutation({
  args: {
    submissionId: v.id("submissions"),
    files: v.array(
      v.object({
        storageId: v.id("_storage"),
        label: v.string(),
        fileType: FILE_TYPE,
        fileName: v.string(),
      }),
    ),
  },
  handler: async (ctx, { submissionId, files }) => {
    const profile = await requireProfile(ctx);
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "submit");

    for (const file of files) {
      await ctx.db.insert("submissionFiles", { submissionId, ...file });
    }

    const now = Date.now();
    const status = now <= submission.dueAt ? "submitted" : "late";
    const subScore = computeSubmissionScore({ status, dueAt: submission.dueAt, submittedAt: now });
    await ctx.db.patch(submissionId, { submittedAt: now, status, submissionScore: subScore });

    await ctx.scheduler.runAfter(0, internal.validationRunner.runValidation, {
      submissionId,
      triggerAutomations: true,
    });
    return null;
  },
});

/** Metadata entries the system writes about a file; they are not figures read from the document. */
const SYSTEM_METADATA_KEYS = new Set(["fileName", "fileType", "fileSize", "documentValidationStatus", "extractedDocumentType", "summaryNotes", "aiReview"]);

/**
 * Corrects one figure the AI read from a file. The new value keeps the old
 * one's type: a number stays a number, anything else is text. An empty value
 * clears it. Validation is not re-run — that would read the document again
 * and overwrite the correction.
 */
export const updateExtractedMetric = mutation({
  args: { fileId: v.id("submissionFiles"), key: v.string(), value: v.string() },
  handler: async (ctx, { fileId, key, value }) => {
    const profile = await requireProfile(ctx);
    const file = await ctx.db.get(fileId);
    if (!file?.extracted) throw new Error("Nothing has been extracted from this file yet");
    const submission = await ctx.db.get(file.submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "edit");
    if (SYSTEM_METADATA_KEYS.has(key)) throw new Error("That entry is not an extracted figure");

    const old = file.extracted.metadata?.[key];
    const text = value.trim();
    let next: string | number | null = text === "" ? null : text;
    if (next !== null && typeof old === "number") {
      const n = Number(text.replace(/,/g, ""));
      if (!Number.isFinite(n)) throw new Error("This figure must be a number");
      next = n;
    }
    await ctx.db.patch(fileId, { extracted: { ...file.extracted, metadata: { ...file.extracted.metadata, [key]: next } } });
    return null;
  },
});

export const replaceSubmissionFile = mutation({
  args: {
    fileId: v.id("submissionFiles"),
    storageId: v.id("_storage"),
    fileName: v.string(),
  },
  handler: async (ctx, { fileId, storageId, fileName }) => {
    const profile = await requireProfile(ctx);
    const file = await ctx.db.get(fileId);
    if (!file) throw new Error("File not found");

    const submission = await ctx.db.get(file.submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "replace");

    // Optionally delete old storage ID here.
    // await ctx.storage.delete(file.storageId);

    await ctx.db.patch(fileId, { storageId, fileName });

    // Mark as submitted/late and re-evaluate score
    const now = Date.now();
    const status = now <= submission.dueAt ? "submitted" : "late";
    const subScore = computeSubmissionScore({ status, dueAt: submission.dueAt, submittedAt: now });
    await ctx.db.patch(submission._id, { submittedAt: now, status, submissionScore: subScore });

    await ctx.scheduler.runAfter(0, internal.validationRunner.runValidation, {
      submissionId: submission._id,
      triggerAutomations: true,
    });
    return null;
  },
});

export const deleteSubmissionFile = mutation({
  args: {
    fileId: v.id("submissionFiles"),
  },
  handler: async (ctx, { fileId }) => {
    const profile = await requireProfile(ctx);
    const file = await ctx.db.get(fileId);
    if (!file) throw new Error("File not found");

    const submission = await ctx.db.get(file.submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "delete files from");

    await ctx.db.delete(fileId);

    const remaining = await ctx.db
      .query("submissionFiles")
      .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
      .collect();

    if (remaining.length === 0) {
      // Nothing left to validate — revert the submission to exactly the state
      // it would be in had nothing ever been uploaded, rather than leaving it
      // marked "submitted"/"late" with a stale score from before the delete.
      const staleResults = await ctx.db
        .query("validationResults")
        .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
        .collect();
      for (const result of staleResults) {
        const items = await ctx.db
          .query("validationChecklistItems")
          .withIndex("by_validationResultId", (q) => q.eq("validationResultId", result._id))
          .collect();
        for (const item of items) await ctx.db.delete(item._id);
        await ctx.db.delete(result._id);
      }

      const now = Date.now();
      await ctx.db.patch(submission._id, {
        status: now <= submission.dueAt ? "pending" : "missing",
        submittedAt: undefined,
        submissionScore: undefined,
        finalScore: undefined,
        bankClosingBalance: undefined,
      });
      return null;
    }

    // Files remain (a multi-file report missing just one) — still submitted,
    // and re-validating will correctly fail the "required file" checks for
    // whatever's now missing.
    const now = Date.now();
    const status = now <= submission.dueAt ? "submitted" : "late";
    const subScore = computeSubmissionScore({ status, dueAt: submission.dueAt, submittedAt: now });
    await ctx.db.patch(submission._id, { submittedAt: now, status, submissionScore: subScore });

    await ctx.scheduler.runAfter(0, internal.validationRunner.runValidation, { submissionId: submission._id });
    return null;
  },
});

/**
 * Creates (or replaces) a daily submission and marks it submitted.
 * Called by the ad-reports auto-submit cron — bypasses user-auth checks.
 */
export const autoSubmitInternal = internalMutation({
  args: {
    templateId:  v.id("reportTemplates"),
    userId:      v.id("users"),
    storageId:   v.id("_storage"),
    fileName:    v.string(),
    fileLabel:   v.string(),
    periodLabel: v.string(),
    periodStart: v.number(),
    periodEnd:   v.number(),
    dueAt:       v.number(),
  },
  handler: async (ctx, args) => {
    // Find an existing submission for this user/template/period.
    const existing = await ctx.db
      .query("submissions")
      .withIndex("by_templateId", (q) => q.eq("templateId", args.templateId))
      .filter((q) =>
        q.and(
          q.eq(q.field("userId"), args.userId),
          q.eq(q.field("periodLabel"), args.periodLabel),
        ),
      )
      .unique();

    let submissionId: Id<"submissions">;
    if (existing) {
      submissionId = existing._id;
      // Replace all previously attached files for this submission.
      const old = await ctx.db
        .query("submissionFiles")
        .withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId))
        .collect();
      for (const f of old) await ctx.db.delete(f._id);
    } else {
      submissionId = await ctx.db.insert("submissions", {
        templateId:    args.templateId,
        userId:        args.userId,
        periodLabel:   args.periodLabel,
        periodStart:   args.periodStart,
        periodEnd:     args.periodEnd,
        dueAt:         args.dueAt,
        status:        "pending",
        isAutoSubmitted: true,
      });
    }

    await ctx.db.insert("submissionFiles", {
      submissionId,
      storageId: args.storageId,
      label:     args.fileLabel,
      fileType:  "xlsx",
      fileName:  args.fileName,
    });

    const now = Date.now();
    const status = now <= args.dueAt ? "submitted" : "late";
    const subScore = computeSubmissionScore({ status, dueAt: args.dueAt, submittedAt: now });
    await ctx.db.patch(submissionId, { submittedAt: now, status, submissionScore: subScore });

    await ctx.scheduler.runAfter(0, internal.validationRunner.runValidation, { submissionId });
    return submissionId;
  },
});

/** Persists a validation run's outcome. Called from the Node action after running a validator. */
export const saveValidationResult = internalMutation({
  args: {
    submissionId: v.id("submissions"),
    score: v.number(),
    summary: v.string(),
    checklist: v.array(
      v.object({
        title: v.string(),
        status: CHECKLIST_STATUS,
        explanation: v.string(),
        severity: v.string(),
        points: v.number(),
        maxPoints: v.number(),
      }),
    ),
    bankClosingBalance: v.optional(v.number()),
    ledgerClosingBalance: v.optional(v.number()),
  },
  handler: async (ctx, { submissionId, score, summary, checklist, bankClosingBalance, ledgerClosingBalance }) => {
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");

    const validationResultId = await ctx.db.insert("validationResults", {
      submissionId,
      score,
      summary,
      computedAt: Date.now(),
    });

    for (const item of checklist) {
      await ctx.db.insert("validationChecklistItems", { validationResultId, ...item });
    }

    const finalScore = finalReportScore(submission.submissionScore ?? 0, score);
    await ctx.db.patch(submissionId, { finalScore, bankClosingBalance, ledgerClosingBalance });

    const template = await ctx.db.get(submission.templateId);
    if (template) {
      await ctx.scheduler.runAfter(0, internal.scores.recomputeDepartmentScore, {
        departmentId: template.departmentId,
      });
    }

    return validationResultId;
  },
});

/** Persists what a validator's parser read out of each uploaded file, for the submission page's "Extracted Data" section. */
export const saveExtractedFileData = internalMutation({
  args: {
    updates: v.array(
      v.object({
        fileId: v.id("submissionFiles"),
        extracted: v.object({
          openingBalance: v.optional(v.number()),
          closingBalance: v.optional(v.number()),
          transactionCount: v.number(),
          metadata: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.null()))),
        }),
      }),
    ),
  },
  handler: async (ctx, { updates }) => {
    for (const { fileId, extracted } of updates) {
      await ctx.db.patch(fileId, { extracted });
    }
  },
});

export const revalidateSubmission = action({
  args: { submissionId: v.id("submissions") },
  handler: async (ctx, { submissionId }) => {
    await ctx.runQuery(internal.submissions.authorizeSubmission, { submissionId, action: "check" });
    await ctx.runAction(internal.validationRunner.runValidation, { submissionId });
    return true;
  },
});

export const getSubmission = query({
  args: { submissionId: v.id("submissions") },
  handler: async (ctx, { submissionId }) => {
    const profile = await requireProfile(ctx);
    const submission = await ctx.db.get(submissionId);
    if (!submission) return null;
    
    const template = await findOrgTemplate(ctx, profile, submission.templateId);
    if (!template) throw new Error("Unauthorized");

    const [employee, files, validationResult] = await Promise.all([
      ctx.db.get(submission.userId),
      ctx.db
        .query("submissionFiles")
        .withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId))
        .collect(),
      ctx.db
        .query("validationResults")
        .withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId))
        .order("desc")
        .first(),
    ]);

    const checklist = validationResult
      ? await ctx.db
          .query("validationChecklistItems")
          .withIndex("by_validationResultId", (q) => q.eq("validationResultId", validationResult._id))
          .collect()
      : [];

    const fileUrls = await Promise.all(
      files.map(async (f) => ({ ...f, url: await ctx.storage.getUrl(f.storageId) })),
    );

    return {
      submission,
      template,
      employeeName: submission.isAutoSubmitted ? "System" : employee && "name" in employee ? employee.name : undefined,
      files: fileUrls,
      validationResult,
      checklist,
    };
  },
});

/**
 * Moves a submission to a different person — e.g. an admin filed a report
 * through their own account on someone's behalf (backdated, or while
 * checking a new file format imports correctly) and now wants it to count
 * against the actual employee instead of themselves.
 */
export const reassignSubmission = mutation({
  args: { submissionId: v.id("submissions"), newUserId: v.id("users") },
  handler: async (ctx, { submissionId, newUserId }) => {
    const profile = await requireRole(ctx, ["admin"]);
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");

    const template = await ctx.db.get(submission.templateId);
    const dept = template ? await ctx.db.get(template.departmentId) : null;
    if (!dept || dept.orgId !== profile.orgId) throw new Error("Unauthorized");

    const newProfile = await ctx.db
      .query("profiles")
      .withIndex("by_userId", (q) => q.eq("userId", newUserId))
      .filter((q) => q.eq(q.field("orgId"), profile.orgId))
      .first();
    if (!newProfile) {
      throw new Error("That user isn't a member of this organization");
    }

    // A shared report has at most one submission per period — reassigning it
    // onto someone who already has their own row for the same period would
    // leave two, so that case is refused rather than silently merged.
    if (template && isShared(template)) {
      const clash = await ctx.db
        .query("submissions")
        .withIndex("by_templateId_periodLabel", (q) =>
          q.eq("templateId", submission.templateId).eq("periodLabel", submission.periodLabel),
        )
        .filter((q) => q.and(q.eq(q.field("userId"), newUserId), q.neq(q.field("_id"), submissionId)))
        .first();
      if (clash) throw new Error("That person already has their own submission for this period");
    }

    await ctx.db.patch(submissionId, { userId: newUserId });
    return null;
  },
});

export const listSubmissionsForTemplate = query({
  args: { templateId: v.id("reportTemplates") },
  handler: async (ctx, { templateId }) => {
    const profile = await requireProfile(ctx);
    if (!(await findOrgTemplate(ctx, profile, templateId))) throw new Error("Unauthorized");
    
    const submissions = await ctx.db
      .query("submissions")
      .withIndex("by_templateId", (q) => q.eq("templateId", templateId))
      .order("desc")
      .take(52);

    return await Promise.all(
      submissions.map(async (s) => {
        const [employee, validationResult] = await Promise.all([
          ctx.db.get(s.userId),
          ctx.db
            .query("validationResults")
            .withIndex("by_submissionId", (q) => q.eq("submissionId", s._id))
            .order("desc")
            .first(),
        ]);
        return {
          ...s,
          employeeName: s.isAutoSubmitted ? "System" : employee && "name" in employee ? employee.name : "Unknown",
          qualityScore: validationResult?.score,
        };
      }),
    );
  },
});

/** Employee portal: reports due today, upcoming, late, completed, and a simple streak. */
export const myPortal = query({
  args: {},
  handler: async (ctx) => {
    const profile = await requireProfile(ctx);
    const submissions = await ctx.db
      .query("submissions")
      .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
      .order("desc")
      .take(52);

    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);

    const dueToday = submissions.filter(
      (s) => s.status === "pending" && s.dueAt >= startOfToday.getTime() && s.dueAt <= now + 86400000,
    );
    const upcoming = submissions.filter((s) => s.status === "pending" && s.dueAt > now + 86400000);
    const late = submissions.filter((s) => s.status === "late" || (s.status === "pending" && s.dueAt < now));
    const completed = submissions.filter((s) => s.status === "submitted" || s.status === "late");

    const scored = completed.filter((s) => s.finalScore !== undefined);
    const performanceScore =
      scored.length === 0
        ? null
        : Math.round(scored.reduce((sum, s) => sum + (s.finalScore ?? 0), 0) / scored.length);

    let streak = 0;
    for (const s of [...completed].sort((a, b) => b.dueAt - a.dueAt)) {
      if (s.status === "submitted") streak++;
      else break;
    }

    const history = await Promise.all(
      completed
        .sort((a, b) => (b.submittedAt ?? b.dueAt) - (a.submittedAt ?? a.dueAt))
        .map(async (s) => {
          const [template, files] = await Promise.all([
            ctx.db.get(s.templateId),
            ctx.db
              .query("submissionFiles")
              .withIndex("by_submissionId", (q) => q.eq("submissionId", s._id))
              .collect(),
          ]);
          return {
            submission: s,
            templateName: template?.name ?? "Unknown report",
            fileCount: files.length,
          };
        }),
    );

    return { dueToday, upcoming, late, completed, performanceScore, streak, history };
  },
});

export const myAssignedTemplates = query({
  args: {},
  handler: async (ctx) => {
    const profile = await requireProfile(ctx);
    const assignments = await ctx.db
      .query("reportAssignments")
      .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
      .collect();
    return await Promise.all(
      assignments.map(async (a) => ({
        assignment: a,
        template: await ctx.db.get(a.templateId),
      })),
    );
  },
});

const CALENDAR_DAYS_BEFORE = 10;
const CALENDAR_DAYS_AFTER = 10;
/**
 * Widest range a single call may request. Covers the full-month dialog grid
 * (max 6 weeks = 42 days) and the Reports tab strip, which grows this range
 * as the employee scrolls — capped well short of this so it never errors.
 */
const MAX_CALENDAR_RANGE_DAYS = 370;

/**
 * What's due each day across an arbitrary date range, for the Reports tab's
 * calendar strip (defaults to a ~3-week window around today) and the full
 * calendar dialog (a month at a time, freely navigable).
 */
/**
 * The day-by-day calendar behind the Work Calendar's list view.
 *
 * Scope follows the caller's role. An employee sees only the reports assigned
 * to them; a manager sees every report in their department and a admin sees
 * the whole organization, with one entry per person responsible so they can
 * see who still owes what. Entries for other people carry `assigneeName`,
 * which is what the UI keys off to show status rather than a submit button.
 */
export const myCalendar = query({
  args: { from: v.optional(v.number()), to: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const profile = await requireProfile(ctx);
    const overseeing = profile.role === "admin" || profile.role === "manager";

    // ── Reports in scope, with everyone responsible for them ───────────────
    const orgProfiles = await ctx.db
      .query("profiles")
      .withIndex("by_orgId", (q) => q.eq("orgId", profile.orgId))
      .collect();
    const nameByUserId = new Map(orgProfiles.map((p) => [p.userId, p.name]));
    const automated = await automatedTemplates(ctx, profile.orgId);

    let templates: Doc<"reportTemplates">[];
    if (overseeing) {
      const departments = await ctx.db
        .query("departments")
        .withIndex("by_orgId", (q) => q.eq("orgId", profile.orgId))
        .collect();
      const inScope =
        profile.role === "manager"
          ? departments.filter((d) => d._id === profile.departmentId)
          : departments;
      templates = (
        await Promise.all(
          inScope.map((d) =>
            ctx.db
              .query("reportTemplates")
              .withIndex("by_departmentId", (q) => q.eq("departmentId", d._id))
              .collect(),
          ),
        )
      ).flat();
    } else {
      const assignments = await ctx.db
        .query("reportAssignments")
        .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
        .collect();
      templates = (await Promise.all(assignments.map((a) => ctx.db.get(a.templateId)))).filter(
        (t): t is Doc<"reportTemplates"> => t !== null,
      );
    }

    // Who owes each report, and everything already submitted against it.
    const owners = new Map<Id<"reportTemplates">, Id<"users">[]>();
    const submissionsByTemplate = new Map<Id<"reportTemplates">, Doc<"submissions">[]>();
    for (const template of templates) {
      if (overseeing) {
        const assignments = await ctx.db
          .query("reportAssignments")
          .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
          .collect();
        owners.set(template._id, assignments.map((a) => a.userId));
        submissionsByTemplate.set(
          template._id,
          await ctx.db
            .query("submissions")
            .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
            .order("desc")
            .take(600),
        );
      } else {
        owners.set(template._id, [profile.userId]);
      }
    }

    if (!overseeing) {
      const mine = await ctx.db
        .query("submissions")
        .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
        .order("desc")
        .take(400);
      for (const template of templates) {
        // A shared report's one submission may belong to a teammate, not me —
        // "mine" alone would wrongly show it as still outstanding.
        submissionsByTemplate.set(
          template._id,
          isShared(template)
            ? await ctx.db
                .query("submissions")
                .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
                .order("desc")
                .take(600)
            : mine.filter((s) => s.templateId === template._id),
        );
      }
    }

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    const defaultFrom = new Date(today);
    defaultFrom.setUTCDate(defaultFrom.getUTCDate() - CALENDAR_DAYS_BEFORE);
    const defaultTo = new Date(today);
    defaultTo.setUTCDate(defaultTo.getUTCDate() + CALENDAR_DAYS_AFTER);

    const from = new Date(args.from ?? defaultFrom.getTime());
    from.setUTCHours(0, 0, 0, 0);
    const to = new Date(args.to ?? defaultTo.getTime());
    to.setUTCHours(0, 0, 0, 0);

    const totalDays = Math.round((to.getTime() - from.getTime()) / 86400000) + 1;
    if (totalDays < 1 || totalDays > MAX_CALENDAR_RANGE_DAYS) {
      throw new Error(`Calendar range must be between 1 and ${MAX_CALENDAR_RANGE_DAYS} days`);
    }

    const days = [];
    for (let offset = 0; offset < totalDays; offset++) {
      const day = new Date(from);
      day.setUTCDate(day.getUTCDate() + offset);
      const dayKey = day.toISOString().slice(0, 10);

      const items = [];
      for (const template of templates) {
        // `day` (UTC midnight) is itself a valid candidate `dueAt` timestamp to probe with.
        // A misconfigured report is skipped rather than blanking the calendar.
        let bounds: PeriodBounds;
        try {
          bounds = boundsForDueAt(template, day.getTime());
        } catch {
          continue;
        }
        if (new Date(bounds.dueAt).toISOString().slice(0, 10) !== dayKey) continue;

        const periodSubmissions = (submissionsByTemplate.get(template._id) ?? []).filter(
          (s) => s.periodLabel === bounds.periodLabel,
        );
        const responsible = owners.get(template._id) ?? [];
        const shared = isShared(template);
        const automation = responsible.length === 0 ? (automated.get(template._id) ?? null) : null;

        // A shared report has exactly one row for the whole team — whoever
        // submits it settles it for everyone responsible. An individual
        // report gets one row per person who owes it, so nobody's gap is
        // hidden behind a colleague who did submit.
        const rows: { userId: Id<"users"> | null }[] = shared
          ? [{ userId: responsible[0] ?? null }]
          : responsible.length > 0
            ? responsible.map((userId) => ({ userId }))
            : [{ userId: null }];

        for (const row of rows) {
          // For unassigned rows, still surface any auto-submitted report for the period.
          const submission = shared
            ? periodSubmissions[0]
            : row.userId
              ? periodSubmissions.find((s) => s.userId === row.userId)
              : periodSubmissions.find((s) => s.isAutoSubmitted) ?? undefined;
          const isMine = shared
            ? responsible.includes(profile.userId)
            : row.userId === profile.userId;

          items.push({
            templateId: template._id,
            templateName: template.name,
            periodLabel: bounds.periodLabel,
            dueAt: bounds.dueAt,
            submissionId: submission?._id ?? null,
            status: submission?.status ?? (row.userId || automation ? "pending" : "unassigned"),
            completed: submission?.status === "submitted" || submission?.status === "late",
            skipped: submission?.status === "skipped",
            allowSkip: template.allowSkip === true,
            ownerId: shared ? (submission?.userId ?? row.userId) : row.userId,
            score: submission?.finalScore ?? null,
            /** Set only when overseeing someone else's report — drives read-only UI. */
            assigneeName: automation
              ? automationLabel(automation)
              : shared
                ? overseeing && !isMine
                  ? sharedAssigneeLabel(responsible, nameByUserId)
                  : null
                : overseeing && row.userId && !isMine
                  ? (nameByUserId.get(row.userId) ?? "Unknown")
                  : null,
            shared,
            automated: automation !== null,
            unassigned: !shared && row.userId === null && !submission && !automation,
            canSubmit: isMine,
          });
        }
      }

      // Surface any submitted/late report whose own due date falls on this day
      // but whose period the current schedule no longer generates (e.g. a
      // schedule change retired that day of the week) — a schedule fix should
      // never make already-completed work disappear from the calendar.
      const addedKeys = new Set(items.map((i) => `${i.templateId}:${i.periodLabel}`));
      for (const template of templates) {
        const periodSubmissions = submissionsByTemplate.get(template._id) ?? [];
        for (const s of periodSubmissions) {
          if (s.status !== "submitted" && s.status !== "late") continue;
          if (new Date(s.dueAt).toISOString().slice(0, 10) !== dayKey) continue;
          const key = `${template._id}:${s.periodLabel}`;
          if (addedKeys.has(key)) continue;
          addedKeys.add(key);

          const responsible = owners.get(template._id) ?? [];
          const shared = isShared(template);
          const automation = responsible.length === 0 ? (automated.get(template._id) ?? null) : null;
          const isMine = shared ? responsible.includes(profile.userId) : s.userId === profile.userId;

          items.push({
            templateId: template._id,
            templateName: template.name,
            periodLabel: s.periodLabel,
            dueAt: s.dueAt,
            submissionId: s._id,
            status: s.status,
            completed: true,
            skipped: false,
            allowSkip: template.allowSkip === true,
            ownerId: s.userId,
            score: s.finalScore ?? null,
            assigneeName: automation
              ? automationLabel(automation)
              : shared
                ? overseeing && !isMine
                  ? sharedAssigneeLabel(responsible, nameByUserId)
                  : null
                : overseeing && !isMine
                  ? (nameByUserId.get(s.userId) ?? "Unknown")
                  : null,
            shared,
            automated: automation !== null,
            unassigned: false,
            canSubmit: isMine,
          });
        }
      }

      days.push({ date: day.getTime(), items });
    }

    return days;
  },
});

const SCORE_PERIOD_GUARD = 400;

/**
 * YTD checklist score per assigned report template: every period due so far
 * this calendar year, its individual earned/possible checklist points (from
 * the persisted validation result when one exists, else the current rules'
 * max), rolled up into a cumulative score for the Score tab.
 */
export const myReportScores = query({
  args: {},
  handler: async (ctx) => {
    const profile = await requireProfile(ctx);
    const assignments = await ctx.db
      .query("reportAssignments")
      .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
      .collect();
    const templates = (await Promise.all(assignments.map((a) => ctx.db.get(a.templateId)))).filter(
      (t): t is Doc<"reportTemplates"> => t !== null,
    );

    const now = Date.now();
    const yearStart = Date.UTC(new Date().getUTCFullYear(), 0, 1);

    return await Promise.all(
      templates.map(async (template) => {
        const ytdPeriods: PeriodBounds[] = [];
        let cursor = periodContaining(template, yearStart);
        let guard = 0;
        while (cursor.dueAt <= now && guard < SCORE_PERIOD_GUARD) {
          ytdPeriods.push(cursor);
          cursor = nextPeriod(template, cursor);
          guard++;
        }

        const shared = isShared(template);
        const periods = await Promise.all(
          ytdPeriods.map(async (bounds) => {
            // Uses .collect() + pick rather than .unique(): a handful of periods have
            // duplicate rows for the same (template, period, user) from earlier backfill
            // runs, which would otherwise throw here. Prefer a non-"missing" row when both exist.
            // For a shared report the one submission may belong to a teammate — matched
            // by period only, not by userId.
            const byPeriod = ctx.db
              .query("submissions")
              .withIndex("by_templateId_periodLabel", (q) =>
                q.eq("templateId", template._id).eq("periodLabel", bounds.periodLabel),
              );
            const matches = shared
              ? await byPeriod.collect()
              : await byPeriod.filter((q) => q.eq(q.field("userId"), profile.userId)).collect();
            const submission = matches.find((s) => s.status !== "missing") ?? matches[0];

            let earned = 0;
            // A skipped period had nothing to file, so it adds nothing to what was possible.
            let possible =
              submission?.status === "skipped"
                ? 0
                : getMaxPossibleScore(template.validatorKey, template.validationRules);
            let checklist: Doc<"validationChecklistItems">[] = [];

            if (submission) {
              const validationResult = await ctx.db
                .query("validationResults")
                .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
                .order("desc")
                .first();
              if (validationResult) {
                checklist = await ctx.db
                  .query("validationChecklistItems")
                  .withIndex("by_validationResultId", (q) => q.eq("validationResultId", validationResult._id))
                  .collect();
                earned = checklist.reduce((sum, c) => sum + c.points, 0);
                possible = checklist.reduce((sum, c) => sum + c.maxPoints, 0);
              }
            }

            return {
              periodLabel: bounds.periodLabel,
              periodStart: bounds.periodStart,
              periodEnd: bounds.periodEnd,
              dueAt: bounds.dueAt,
              status: submission?.status ?? "missing",
              submissionId: submission?._id ?? null,
              earned,
              possible,
              checklist,
            };
          }),
        );

        periods.sort((a, b) => b.dueAt - a.dueAt);

        const earned = periods.reduce((sum, p) => sum + p.earned, 0);
        const possible = periods.reduce((sum, p) => sum + p.possible, 0);
        const dept = await ctx.db.get(template.departmentId);

        return {
          templateId: template._id,
          templateName: template.name,
          departmentId: template.departmentId,
          departmentName: dept?.name ?? "Unknown",
          earned,
          possible,
          periods,
        };
      }),
    );
  },
});

// ─── Timeline ─────────────────────────────────────────────────────────────────

/** How each report's due date looks once every assignee is accounted for. */
type DueState = "complete" | "partial" | "overdue" | "upcoming" | "unassigned" | "skipped";

/**
 * Every report due inside a date window, grouped by department — the data
 * behind the Work Calendar's Timeline view.
 *
 * Scope follows the caller's role: an admin oversees the whole organization, a
 * manager their own department, and an employee only what they are assigned.
 * Due dates come from the same cadence engine the rest of the app uses, so a
 * report that has never been submitted still appears on the days it is owed.
 */
export const reportTimeline = query({
  args: { from: v.number(), to: v.number() },
  handler: async (ctx, { from: rawFrom, to: rawTo }) => {
    const profile = await requireProfile(ctx);

    const from = new Date(rawFrom);
    from.setUTCHours(0, 0, 0, 0);
    const to = new Date(rawTo);
    to.setUTCHours(23, 59, 59, 999);

    const totalDays = Math.round((to.getTime() - from.getTime()) / 86400000);
    if (totalDays < 1 || totalDays > MAX_CALENDAR_RANGE_DAYS) {
      throw new Error(`Timeline range must be between 1 and ${MAX_CALENDAR_RANGE_DAYS} days`);
    }

    // ── Which departments and reports the caller may see ────────────────────
    const allDepartments = await ctx.db
      .query("departments")
      .withIndex("by_orgId", (q) => q.eq("orgId", profile.orgId))
      .collect();

    let departments = allDepartments;
    if (profile.role === "manager") {
      departments = allDepartments.filter((d) => d._id === profile.departmentId);
    } else if (profile.role === "employee") {
      const myAssignments = await ctx.db
        .query("reportAssignments")
        .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
        .collect();
      const myTemplates = (
        await Promise.all(myAssignments.map((a) => ctx.db.get(a.templateId)))
      ).filter((t): t is Doc<"reportTemplates"> => t !== null);
      const myDepartmentIds = new Set(myTemplates.map((t) => t.departmentId));
      departments = allDepartments.filter((d) => myDepartmentIds.has(d._id));
    }

    const visibleToEmployee =
      profile.role === "employee"
        ? new Set(
            (
              await ctx.db
                .query("reportAssignments")
                .withIndex("by_userId", (q) => q.eq("userId", profile.userId))
                .collect()
            ).map((a) => a.templateId),
          )
        : null;

    const now = Date.now();
    const automated = await automatedTemplates(ctx, profile.orgId);
    const groups = [];

    for (const department of departments) {
      const templates = await ctx.db
        .query("reportTemplates")
        .withIndex("by_departmentId", (q) => q.eq("departmentId", department._id))
        .collect();

      const reports = [];
      for (const template of templates) {
        if (visibleToEmployee && !visibleToEmployee.has(template._id)) continue;

        const assignments = await ctx.db
          .query("reportAssignments")
          .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
          .collect();
        const assigneeIds = assignments.map((a) => a.userId);

        const submissions = await ctx.db
          .query("submissions")
          .withIndex("by_templateId", (q) => q.eq("templateId", template._id))
          .order("desc")
          .take(600);

        // A shared report needs only one submission per period no matter how
        // many people are responsible for making sure it happens.
        // An automation-owned report has no assignees but is still owed once.
        const automation = assigneeIds.length === 0 ? (automated.get(template._id) ?? null) : null;
        const expectedCount = automation
          ? 1
          : isShared(template)
            ? (assigneeIds.length > 0 ? 1 : 0)
            : assigneeIds.length;

        // Walk the report's own periods across the window. A misconfigured
        // report (e.g. "cycle" with no settings) is skipped, not fatal.
        const due = [];
        try {
          let cursor = periodContaining(template, from.getTime());
          let guard = 0;
          while (cursor.dueAt <= to.getTime() && guard < MAX_CALENDAR_RANGE_DAYS + 10) {
            if (cursor.dueAt >= from.getTime()) {
              const forPeriod = submissions.filter((s) => s.periodLabel === cursor.periodLabel);
              const done = forPeriod.filter(
                (s) => s.status === "submitted" || s.status === "late",
              );

              const isExcluded =
                isExcludedDay(new Date(cursor.periodStart), template) ||
                isExcludedDay(new Date(cursor.dueAt), template);

              if (isExcluded && done.length === 0) {
                // Categorized as skipped with no submission — omit dot completely from timeline
              } else {
                const skippedCount = forPeriod.filter((s) => s.status === "skipped").length;
                let state: DueState;
                if (expectedCount === 0) {
                  state = "unassigned";
                } else if (done.length >= expectedCount) {
                  state = "complete";
                } else if (done.length + skippedCount >= expectedCount) {
                  // Everyone has either filed or skipped: all-skipped reads as
                  // skipped, a mix as complete.
                  state = done.length > 0 ? "complete" : "skipped";
                } else if (done.length > 0) {
                  state = "partial";
                } else if (cursor.dueAt < now) {
                  state = "overdue";
                } else {
                  state = "upcoming";
                }

                due.push({
                  dueAt: cursor.dueAt,
                  /** UTC midnight of the due day — the timeline's column key. */
                  day: Date.parse(`${new Date(cursor.dueAt).toISOString().slice(0, 10)}T00:00:00Z`),
                  periodLabel: cursor.periodLabel,
                  state,
                  submitted: done.length,
                  expected: expectedCount,
                });
              }
            }
            cursor = nextPeriod(template, cursor);
            guard++;
          }
        } catch {
          // Leave `due` empty for a report whose schedule cannot be computed.
        }

        // A schedule change (e.g. newly excluding a day of the week) can retire
        // a period the cursor above no longer walks through — if real work was
        // actually submitted against that retired period, surface it anyway
        // rather than letting a completed report vanish from the timeline.
        const visitedLabels = new Set(due.map((d) => d.periodLabel));
        const orphanLabels = new Set(
          submissions
            .filter((s) => !visitedLabels.has(s.periodLabel))
            .map((s) => s.periodLabel),
        );
        for (const label of orphanLabels) {
          const forPeriod = submissions.filter((s) => s.periodLabel === label);
          const done = forPeriod.filter((s) => s.status === "submitted" || s.status === "late");
          if (done.length === 0) continue;

          const anchorDueAt = Math.max(...forPeriod.map((s) => s.dueAt));
          if (anchorDueAt < from.getTime() || anchorDueAt > to.getTime()) continue;

          due.push({
            dueAt: anchorDueAt,
            day: Date.parse(`${new Date(anchorDueAt).toISOString().slice(0, 10)}T00:00:00Z`),
            periodLabel: label,
            state: done.length >= expectedCount ? "complete" : "partial",
            submitted: done.length,
            expected: expectedCount,
          });
        }

        reports.push({
          templateId: template._id,
          name: template.name,
          cadence: template.cadence,
          assigneeCount: assigneeIds.length,
          /** Name of the automation that files this report, when no one is assigned. */
          automation,
          due,
        });
      }

      if (reports.length === 0) continue;
      groups.push({
        departmentId: department._id,
        departmentName: department.name,
        reports: reports.sort((a, b) => a.name.localeCompare(b.name)),
      });
    }

    return {
      role: profile.role,
      from: from.getTime(),
      to: to.getTime(),
      departments: groups.sort((a, b) => a.departmentName.localeCompare(b.departmentName)),
    };
  },
});
