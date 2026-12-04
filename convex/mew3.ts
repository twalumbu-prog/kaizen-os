import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { requireProfile } from "./lib/roles";
import { assertCanActOnSubmission } from "./submissions";
import { fieldValues } from "./lib/mew3/fieldValues";
import { normalizeDate, normalizeMethod } from "./lib/mew3/recon";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { addDays } from "./lib/mew3/recon";
import { EXPORT_KINDS, latestPerDay } from "./lib/mew3/export";

/**
 * MEW3 Apartments — Finance's daily reports and the reconciliation that
 * checks them against each other and MoneyWise. This file holds the setup
 * and database side; the automation itself is in mew3Recon.ts and the rules
 * in lib/mew3/.
 */

export const KIND = "mew3DailyRecon";

type Field = { key: string; label: string; description?: string };
// Labels are chosen so the admin screen's label→key rule gives back the same key.
const GUEST_FIELDS: Field[] = [
  { key: "guestName", label: "Guest Name", description: "Name of guest" },
  { key: "room", label: "Room", description: "Room number, e.g. Room 1" },
  { key: "checkIn", label: "Check In", description: "Date of arrival" },
  { key: "checkOut", label: "Check Out", description: "Date of check-out" },
  { key: "nights", label: "Nights", description: "Number of days of stay, when written" },
  { key: "phone", label: "Phone", description: "Phone number" },
  { key: "address", label: "Address" },
  { key: "nationality", label: "Nationality" },
  { key: "idNumber", label: "Id Number", description: "NRC / passport number" },
  { key: "email", label: "Email", description: "Email address" },
  { key: "company", label: "Company", description: "Company / business" },
  { key: "occupancy", label: "Occupancy", description: "Single or double occupancy, as ticked" },
  { key: "amount", label: "Amount", description: "Amount paid" },
  { key: "receiptNumber", label: "Receipt Number" },
];
const RECEIPT_FIELDS: Field[] = [
  { key: "receiptNumber", label: "Receipt Number", description: "Red receipt number" },
  { key: "date", label: "Date" },
  { key: "guestName", label: "Guest Name", description: "Received from" },
  { key: "amount", label: "Amount", description: "Total received in Kwacha" },
  { key: "paymentMethod", label: "Payment Method", description: "Cash / Cheque No. line or ticked box" },
];
const DEPOSIT_FIELDS: Field[] = [
  { key: "date", label: "Date" },
  { key: "amount", label: "Amount" },
  { key: "source", label: "Source", description: "Cash or mobile money" },
  { key: "destination", label: "Destination", description: "Account or wallet credited" },
  { key: "reference", label: "Reference" },
];

const DOC_REPORTS = [
  {
    validatorKey: "mew3GuestRegister",
    name: "Daily Guest Register",
    fileLabel: "Guest Register",
    metricKey: "checkIns",
    metricLabel: "Check-ins",
    aiFields: GUEST_FIELDS,
  },
  {
    validatorKey: "mew3Receipts",
    name: "Daily Receipts",
    fileLabel: "Receipts",
    metricKey: "totalReceived",
    metricLabel: "Total receipted (K)",
    aiFields: RECEIPT_FIELDS,
  },
  {
    validatorKey: "mew3Deposits",
    name: "Daily Proof of Deposit",
    fileLabel: "Proof of Deposit",
    metricKey: "totalDeposited",
    metricLabel: "Total deposited (K)",
    aiFields: DEPOSIT_FIELDS,
  },
] as const;

const OUTPUT_NAME = "Daily Reconciliation";

async function ensureTemplate(
  ctx: MutationCtx,
  departmentId: Id<"departments">,
  existing: Doc<"reportTemplates">[],
  spec: { validatorKey: string; name: string; fileLabel: string; fileTypes: Array<"pdf" | "jpg" | "png" | "xlsx">; allowMultiple?: boolean; aiFields?: readonly Field[]; metricKey: string; metricLabel: string },
): Promise<{ id: Id<"reportTemplates">; created: boolean }> {
  const found = existing.find((t) => t.validatorKey === spec.validatorKey);
  if (found) {
    // Templates set up before multi-file slots existed pick the setting up on the next run.
    if (spec.allowMultiple && found.requiredFiles.some((f) => !f.allowMultiple)) {
      await ctx.db.patch(found._id, { requiredFiles: found.requiredFiles.map((f) => ({ ...f, allowMultiple: true })) });
    }
    if (!found.dueSameDay) await ctx.db.patch(found._id, { dueSameDay: true });
    if (spec.aiFields && !found.aiExtractionFields?.length) await ctx.db.patch(found._id, { aiExtractionFields: [...spec.aiFields] });
    return { id: found._id, created: false };
  }
  const id = await ctx.db.insert("reportTemplates", {
    departmentId,
    name: spec.name,
    cadence: "daily",
    // The day's paperwork is filed on the day itself, not the morning after.
    dueSameDay: true,
    ...(spec.aiFields ? { aiExtractionFields: [...spec.aiFields] } : {}),
    validatorKey: spec.validatorKey,
    weight: 1,
    // One register, one receipt bundle and one deposit proof per day, however many people can file it.
    sharingMode: "shared",
    requiredFiles: [{ label: spec.fileLabel, fileTypes: spec.fileTypes, required: true, ...(spec.allowMultiple ? { allowMultiple: true } : {}) }],
    validationRules: [],
    outcomeBenchmark: { metricKey: spec.metricKey, metricLabel: spec.metricLabel, showBenchmarkOnChart: false },
  });
  return { id, created: true };
}

/**
 * Sets up MEW3 Apartments: a Finance department with the three daily
 * document reports, the Daily Reconciliation report and the automation that
 * fills it. Idempotent — run again and it only adds what is missing.
 *
 *   npx convex run mew3:setupMew3Finance '{}'
 */
export const setupMew3Finance = internalMutation({
  args: { orgName: v.optional(v.string()) },
  handler: async (ctx, { orgName }) => {
    const orgs = await ctx.db.query("organizations").collect();
    const wanted = orgName?.toLowerCase().trim();
    const org = orgs.find((o) => (wanted ? o.name.toLowerCase().trim() === wanted : /mew\s*3/i.test(o.name)));
    if (!org) throw new Error(`No organization ${orgName ? `named "${orgName}"` : "matching MEW3"} — orgs are: ${orgs.map((o) => o.name).join(", ")}`);

    const created: string[] = [];
    const depts = await ctx.db.query("departments").withIndex("by_orgId", (q) => q.eq("orgId", org._id)).collect();
    let departmentId = depts.find((d) => d.name.toLowerCase().includes("finance"))?._id;
    if (!departmentId) {
      departmentId = await ctx.db.insert("departments", { orgId: org._id, name: "Finance", slug: "finance" });
      created.push("department: Finance");
    }

    const existing = await ctx.db.query("reportTemplates").withIndex("by_departmentId", (q) => q.eq("departmentId", departmentId)).collect();
    for (const r of DOC_REPORTS) {
      const t = await ensureTemplate(ctx, departmentId, existing, { ...r, fileTypes: ["pdf", "jpg", "png"], allowMultiple: true });
      if (t.created) created.push(`report: ${r.name}`);
    }
    const output = await ensureTemplate(ctx, departmentId, existing, {
      validatorKey: KIND,
      name: OUTPUT_NAME,
      fileLabel: "Reconciliation Workbook",
      fileTypes: ["xlsx"],
      metricKey: "score",
      metricLabel: "Checks passed (%)",
    });
    if (output.created) created.push(`report: ${OUTPUT_NAME}`);

    const automation = await ctx.db
      .query("automations")
      .withIndex("by_orgId", (q) => q.eq("orgId", org._id))
      .filter((q) => q.eq(q.field("kind"), KIND))
      .first();
    if (!automation) {
      await ctx.db.insert("automations", {
        orgId: org._id,
        kind: KIND,
        name: "Daily Guest, Receipt & MoneyWise Reconciliation",
        description:
          "Once a day's guest register, receipts and proof of deposit are all submitted, checks that every check-in was receipted for the right number of nights, every receipt is booked as revenue in MoneyWise, cash and mobile money were deposited, and MoneyWise's inflows match what was collected. Submits a reconciliation workbook with a running master guest register. Re-checks the previous two days each morning to pick up late MoneyWise entries.",
        schedule: "When all three daily documents are in · re-check daily at 06:00 Lusaka",
        enabled: true,
        outputTemplateId: output.id,
      });
      created.push("automation: Daily Reconciliation");
    } else if (automation.outputTemplateId !== output.id) {
      await ctx.db.patch(automation._id, { outputTemplateId: output.id });
    }

    return { org: org.name, created };
  },
});

// ── Extracted rows ───────────────────────────────────────────────────────────

/** Saves what a validator read from a submission, replacing any earlier reading of it. */
export const saveExtractedRecords = internalMutation({
  args: {
    orgId: v.id("organizations"),
    submissionId: v.id("submissions"),
    kind: v.string(),
    date: v.string(),
    rows: v.string(),
  },
  handler: async (ctx, args) => {
    const old = await ctx.db.query("extractedRecords").withIndex("by_submissionId", (q) => q.eq("submissionId", args.submissionId)).collect();
    for (const r of old) await ctx.db.delete(r._id);
    await ctx.db.insert("extractedRecords", { ...args, extractedAt: Date.now() });
  },
});

/** The rows read from a submission's documents, for showing on its page. Null when nothing was read. */
export const recordsForSubmission = query({
  args: { submissionId: v.id("submissions") },
  handler: async (ctx, { submissionId }) => {
    const profile = await requireProfile(ctx);
    const rec = await ctx.db.query("extractedRecords").withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId)).first();
    if (!rec || rec.orgId !== profile.orgId) return null;
    const submission = await ctx.db.get(submissionId);
    const template = submission ? await ctx.db.get(submission.templateId) : null;
    return {
      kind: rec.kind,
      date: rec.date,
      extractedAt: rec.extractedAt,
      fields: (template?.aiExtractionFields ?? []).map((f) => ({ key: f.key, label: f.label })),
      rows: JSON.parse(rec.rows) as Array<Record<string, unknown>>,
    };
  },
});

const NUMERIC_KEYS = new Set(["amount", "nights", "guests"]);
const DATE_KEYS = new Set(["checkIn", "checkOut", "date"]);

function coerce(key: string, raw: string): string | number | null {
  const text = raw.trim();
  if (text === "") return null;
  if (NUMERIC_KEYS.has(key)) {
    const n = Number(text.replace(/,/g, ""));
    if (!Number.isFinite(n)) throw new Error(`${key} must be a number`);
    return n;
  }
  if (DATE_KEYS.has(key)) {
    const d = normalizeDate(text);
    if (!d) throw new Error("Enter the date as YYYY-MM-DD or DD/MM/YYYY");
    return d;
  }
  return text;
}

/**
 * Corrects a value read from a MEW3 document. With `rowIndex` it changes that
 * row. Without, it changes the field for the whole document: directly when
 * there is one row, or by splitting "A; B" across the rows when the parts
 * match them. The reconciliation then re-runs for the day on the corrected rows.
 */
export const setRecordValue = mutation({
  args: { submissionId: v.id("submissions"), key: v.string(), value: v.string(), rowIndex: v.optional(v.number()) },
  handler: async (ctx, { submissionId, key, value, rowIndex }) => {
    const profile = await requireProfile(ctx);
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");
    await assertCanActOnSubmission(ctx, profile, submission, "edit");
    const rec = await ctx.db.query("extractedRecords").withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId)).first();
    if (!rec || rec.orgId !== profile.orgId) throw new Error("No records were read from this submission");
    await editRecord(ctx, submission, rec, key, value, rowIndex);
    return null;
  },
});

/** A correction made by the platform team on a user's say-so (e.g. `npx convex run mew3:correctRecord`). */
export const correctRecord = internalMutation({
  args: { submissionId: v.id("submissions"), key: v.string(), value: v.string(), rowIndex: v.optional(v.number()) },
  handler: async (ctx, { submissionId, key, value, rowIndex }) => {
    const submission = await ctx.db.get(submissionId);
    if (!submission) throw new Error("Submission not found");
    const rec = await ctx.db.query("extractedRecords").withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId)).first();
    if (!rec) throw new Error("No records were read from this submission");
    await editRecord(ctx, submission, rec, key, value, rowIndex);
    return null;
  },
});

async function editRecord(ctx: MutationCtx, submission: Doc<"submissions">, rec: Doc<"extractedRecords">, key: string, value: string, rowIndex: number | undefined) {
  const submissionId = submission._id;
  const rows = JSON.parse(rec.rows) as Array<Record<string, unknown>>;

  const apply = (row: Record<string, unknown>, raw: string) => {
    const v2 = coerce(key, raw);
    const isExtra = !(key in row) && row.extra && typeof row.extra === "object" && key in (row.extra as object);
    if (isExtra) (row.extra as Record<string, unknown>)[key] = v2;
    else row[key] = v2;
    if (key === "paymentMethod" && "methodWritten" in row) {
      row.methodWritten = v2;
      row.paymentMethod = normalizeMethod(v2 === null ? null : String(v2));
    } else if (key === "paymentMethod") {
      row.paymentMethod = v2 === null ? null : normalizeMethod(String(v2));
    }
  };

  if (rowIndex !== undefined) {
    if (!rows[rowIndex]) throw new Error("That row no longer exists");
    apply(rows[rowIndex], value);
  } else if (rows.length === 1) {
    apply(rows[0], value);
  } else {
    const parts = value.split(";").map((p) => p.trim());
    if (NUMERIC_KEYS.has(key) || parts.length !== rows.length) {
      throw new Error(`This value comes from ${rows.length} rows — edit them one at a time in the records table.`);
    }
    rows.forEach((row, i) => apply(row, parts[i]));
  }

  await ctx.db.patch(rec._id, { rows: JSON.stringify(rows) });

  // Keep the Extracted Metrics & Figures panel of every file in step with the rows.
  const template = await ctx.db.get(submission.templateId);
  const values = fieldValues(rows, template?.aiExtractionFields ?? []);
  const files = await ctx.db.query("submissionFiles").withIndex("by_submissionId", (q) => q.eq("submissionId", submissionId)).collect();
  for (const f of files) {
    if (f.extracted) await ctx.db.patch(f._id, { extracted: { ...f.extracted, metadata: { ...f.extracted.metadata, ...values } } });
  }

  await ctx.scheduler.runAfter(0, internal.mew3Recon.runOnDocumentSubmitted, { orgId: rec.orgId, date: rec.date });
}

/** How far back stays and receipts are looked up for multi-day stays and the master register. */
const HISTORY_DAYS = 90;

/** Everything the reconciliation needs for one day. */
export const loadDay = internalQuery({
  args: { automationId: v.id("automations"), date: v.string() },
  handler: async (ctx, { automationId, date }) => {
    const automation = await ctx.db.get(automationId);
    if (!automation?.outputTemplateId) return null;
    const output = await ctx.db.get(automation.outputTemplateId);
    if (!output) return null;
    const orgId = automation.orgId;

    // Latest reading per day; a re-submitted document replaces the earlier one.
    const read = async (kind: string, from: string) => {
      const rows = await ctx.db
        .query("extractedRecords")
        .withIndex("by_orgId_kind_date", (q) => q.eq("orgId", orgId).eq("kind", kind).gte("date", from).lte("date", date))
        .collect();
      const latest = new Map<string, (typeof rows)[number]>();
      for (const r of rows) if ((latest.get(r.date)?.extractedAt ?? 0) < r.extractedAt) latest.set(r.date, r);
      return [...latest.values()].map((r) => ({ date: r.date, rows: r.rows }));
    };
    const since = addDays(date, -HISTORY_DAYS);

    const admin = await ctx.db
      .query("profiles")
      .withIndex("by_orgId", (q) => q.eq("orgId", orgId))
      .filter((q) => q.eq(q.field("role"), "admin"))
      .first();

    return {
      orgId,
      output,
      adminUserId: admin?.userId ?? null,
      guestRegisters: await read("guestRegister", since),
      receipts: await read("receipts", since),
      deposits: await read("deposits", date),
    };
  },
});

/** Dates in the last `days` days that have all three documents read — what a manual run reconciles. */
export const completeDates = internalQuery({
  args: { orgId: v.id("organizations"), days: v.number() },
  handler: async (ctx, { orgId, days }) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = addDays(today, -days);
    const datesOf = async (kind: string) =>
      new Set(
        (
          await ctx.db
            .query("extractedRecords")
            .withIndex("by_orgId_kind_date", (q) => q.eq("orgId", orgId).eq("kind", kind).gte("date", from))
            .collect()
        ).map((r) => r.date),
      );
    const [g, r, d] = await Promise.all([datesOf("guestRegister"), datesOf("receipts"), datesOf("deposits")]);
    return [...g].filter((x) => r.has(x) && d.has(x)).sort();
  },
});

export const listEnabled = internalQuery({
  args: { orgId: v.optional(v.id("organizations")) },
  handler: async (ctx, { orgId }) => {
    const all = orgId
      ? await ctx.db.query("automations").withIndex("by_orgId", (q) => q.eq("orgId", orgId)).collect()
      : await ctx.db.query("automations").collect();
    return all.filter((a) => a.enabled && a.kind === KIND).map((a) => ({ _id: a._id, orgId: a.orgId }));
  },
});

/**
 * What the key-protected export (GET /api/mew3/records) returns: the latest reading of each
 * guest register, receipts and proof-of-deposit document in a date range, for the MEW3 automation's org.
 */
export const exportRecords = internalQuery({
  args: { from: v.string(), to: v.string(), kinds: v.array(v.string()) },
  handler: async (ctx, { from, to, kinds }) => {
    const enabled = (await ctx.db.query("automations").collect()).filter((a) => a.enabled && a.kind === KIND);
    const orgIds = [...new Set(enabled.map((a) => a.orgId))];
    if (orgIds.length !== 1) return { ok: false as const, error: orgIds.length ? "More than one organization has the MEW3 reconciliation enabled." : "The MEW3 reconciliation is not enabled." };
    const orgId = orgIds[0];
    const found = [];
    for (const kind of kinds.filter((k) => (EXPORT_KINDS as readonly string[]).includes(k))) {
      found.push(
        ...(await ctx.db
          .query("extractedRecords")
          .withIndex("by_orgId_kind_date", (q) => q.eq("orgId", orgId).eq("kind", kind).gte("date", from).lte("date", to))
          .collect()),
      );
    }
    return {
      ok: true as const,
      records: latestPerDay(found).map((r) => ({
        kind: r.kind,
        date: r.date,
        submissionId: r.submissionId as string,
        extractedAt: r.extractedAt,
        rows: JSON.parse(r.rows) as unknown,
      })),
    };
  },
});

/** The day's latest proof-of-deposit reading, plus the automation (and its settings) it belongs to. */
export const depositsForDay = internalQuery({
  args: { orgId: v.id("organizations"), date: v.string() },
  handler: async (ctx, { orgId, date }) => {
    const automation = (await ctx.db.query("automations").withIndex("by_orgId", (q) => q.eq("orgId", orgId)).collect()).find((a) => a.enabled && a.kind === KIND);
    if (!automation) return null;
    const rows = await ctx.db
      .query("extractedRecords")
      .withIndex("by_orgId_kind_date", (q) => q.eq("orgId", orgId).eq("kind", "deposits").eq("date", date))
      .collect();
    const latest = latestPerDay(rows)[0];
    return { automationId: automation._id, config: automation.config ?? null, rows: latest ? latest.rows : null };
  },
});

/** What was last sent to MoneyWise for a day, so a re-run only sends what changed. */
export const getPushState = internalQuery({
  args: { automationId: v.id("automations"), itemId: v.string() },
  handler: async (ctx, { automationId, itemId }) => {
    const row = await ctx.db.query("automationProcessed").withIndex("by_automationId_itemId", (q) => q.eq("automationId", automationId).eq("itemId", itemId)).first();
    return row?.note ?? null;
  },
});

export const savePushState = internalMutation({
  args: { automationId: v.id("automations"), itemId: v.string(), note: v.string() },
  handler: async (ctx, { automationId, itemId, note }) => {
    const row = await ctx.db.query("automationProcessed").withIndex("by_automationId_itemId", (q) => q.eq("automationId", automationId).eq("itemId", itemId)).first();
    if (row) await ctx.db.patch(row._id, { note });
    else await ctx.db.insert("automationProcessed", { automationId, itemId, note });
  },
});
