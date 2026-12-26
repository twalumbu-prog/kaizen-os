import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const ROLES = v.union(
  v.literal("admin"),
  v.literal("manager"),
  v.literal("employee"),
);

export const CHANNEL = v.union(
  v.literal("gmail"),
  v.literal("whatsapp"),
  v.literal("instagram"),
  v.literal("facebook"),
);

export const CADENCE = v.union(
  v.literal("daily"),
  /** Every working day — Monday to Friday, no weekend periods. */
  v.literal("weekday"),
  v.literal("weekly"),
  v.literal("monthly"),
  /** A repeating run of active weeks separated by a break — see CYCLE_CONFIG. */
  v.literal("cycle"),
);

/**
 * Settings for the `cycle` cadence. Kept generic on purpose: a school reads
 * these as terms, another business as production runs or seasons.
 */
export const CYCLE_CONFIG = v.object({
  /** UTC ms, midnight — the first cycle's opening day. */
  anchor: v.number(),
  /** Active weeks per cycle. */
  lengthWeeks: v.number(),
  /** Break between cycles, in days. */
  gapDays: v.number(),
  /** 1-based week within the cycle at whose end the report falls due. */
  dueWeek: v.number(),
  /** Word used in period labels — "Term", "Sprint". Defaults to "Cycle". */
  label: v.optional(v.string()),
});

export const AI_EXTRACTION_FIELD = v.object({
  key: v.string(),
  label: v.string(),
  description: v.optional(v.string()),
});

export const OUTCOME_BENCHMARK = v.object({
  metricKey: v.optional(v.string()),
  metricLabel: v.optional(v.string()),
  targetBenchmark: v.optional(v.number()),
  showBenchmarkOnChart: v.optional(v.boolean()),
  exceptional: v.optional(v.number()),
  good: v.optional(v.number()),
  average: v.optional(v.number()),
  bad: v.optional(v.number()),
  terrible: v.optional(v.number()),
});

export const SUBMISSION_STATUS = v.union(
  v.literal("pending"),
  v.literal("submitted"),
  v.literal("late"),
  v.literal("missing"),
  /** Deliberately not filed because there was no activity — not a gap, not scored. */
  v.literal("skipped"),
);

export const CHECKLIST_STATUS = v.union(
  v.literal("pass"),
  v.literal("fail"),
  v.literal("warning"),
);

export const FILE_TYPE = v.union(
  v.literal("xlsx"),
  v.literal("pdf"),
  v.literal("csv"),
  /** Photos of paperwork — nothing is extracted from these, they are reviewed as images. */
  v.literal("jpg"),
  v.literal("png"),
  /** Word documents — like jpg/png, nothing is extracted, reviewed as a document. */
  v.literal("docx"),
);

export default defineSchema({
  ...authTables,
  // Extends the auth `users` table with orgName so the signup profile()
  // function can pass it through without being rejected by the schema.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.float64()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.float64()),
    isAnonymous: v.optional(v.boolean()),
    orgName: v.optional(v.string()),
    /** Only held between sign-up and ensureProfile, which uses it and clears it. */
    inviteCode: v.optional(v.string()),
    selectedOrgId: v.optional(v.id("organizations")),
  })
    .index("email", ["email"])
    .index("phone", ["phone"]),

  // Extends Convex Auth's `users` table with app-specific fields.
  profiles: defineTable({
    userId: v.id("users"),
    orgId: v.id("organizations"),
    role: ROLES,
    departmentId: v.optional(v.id("departments")),
    name: v.string(),
  })
    .index("by_userId", ["userId"])
    .index("by_orgId", ["orgId"]),

  organizations: defineTable({
    name: v.string(),
    /** Secret that lets someone join. Admins only: see organizations.getInviteCode. */
    inviteCode: v.optional(v.string()),
  }).index("by_inviteCode", ["inviteCode"]),

  departments: defineTable({
    orgId: v.id("organizations"),
    name: v.string(),
    slug: v.string(),
  })
    .index("by_orgId", ["orgId"])
    .index("by_slug", ["slug"]),

  departmentMembers: defineTable({
    departmentId: v.id("departments"),
    userId: v.id("users"),
    roleInDept: v.string(),
  })
    .index("by_departmentId", ["departmentId"])
    .index("by_userId", ["userId"]),

  reportTemplates: defineTable({
    departmentId: v.id("departments"),
    name: v.string(),
    cadence: CADENCE,
    /** Required when `cadence` is "cycle"; ignored otherwise. */
    cycle: v.optional(CYCLE_CONFIG),
    /** Monthly only: day of the following month it falls due, instead of the 1st. */
    dueDayOfMonth: v.optional(v.number()),
    validatorKey: v.string(),
    weight: v.number(),
    /**
     * Whether each assignee owes their own copy ("individual" — e.g. Sales
     * targets, one submission per person) or the whole group shares a single
     * submission ("shared" — e.g. NAPSA/NHIMA/PAYE receipts, where only one
     * copy of the document exists no matter how many people are responsible
     * for making sure it gets filed). Undefined means "individual", so every
     * report created before this field existed keeps its current behavior.
     */
    sharingMode: v.optional(v.union(v.literal("individual"), v.literal("shared"))),
    /**
     * When true, a period can be marked "skipped" from the Work Calendar —
     * for reports with nothing to file on quiet days (no activity), so a
     * deliberate skip is not read as a missing submission.
     */
    allowSkip: v.optional(v.boolean()),
    /** Admin-entered opening balance for the first-ever period, when there's no prior period to roll forward from. */
    startingBalance: v.optional(v.number()),
    /**
     * Days of the week (0 = Sunday, 1 = Monday ... 6 = Saturday) on which reporting is excluded.
     * e.g. [0, 1, 6] for Sunday, Monday, Saturday.
     */
    excludedDaysOfWeek: v.optional(v.array(v.number())),
    dueSameDay: v.optional(v.boolean()),
    /** Explicit YYYY-MM-DD date strings to exclude from reporting (e.g. holidays). */
    excludedDates: v.optional(v.array(v.string())),
    /** Target outcome benchmarks and reference line settings. */
    outcomeBenchmark: v.optional(OUTCOME_BENCHMARK),
    requiredFiles: v.array(
      v.object({
        label: v.string(),
        /** Formats accepted for this slot — at least one, enforced in reportTemplates.ts. */
        fileTypes: v.optional(v.array(FILE_TYPE)),
        fileType: v.optional(FILE_TYPE),
        required: v.boolean(),
        /** The submitter may attach several files to this slot (e.g. one phone photo per page). */
        allowMultiple: v.optional(v.boolean()),
        /**
         * A reference file an admin has attached for this slot: either a
         * blank "template" to fill in and submit, or a "sample" of what a
         * real one looks like — for documents nobody templates, like a
         * government receipt, where the point is just showing what to expect.
         */
        referenceFile: v.optional(
          v.object({
            storageId: v.id("_storage"),
            fileName: v.string(),
            fileType: FILE_TYPE,
            kind: v.union(v.literal("template"), v.literal("sample")),
          }),
        ),
      }),
    ),
    validationRules: v.array(
      v.object({
        key: v.string(),
        label: v.string(),
        enabled: v.boolean(),
        tolerance: v.optional(v.number()),
      }),
    ),
    quickbooksAccountId: v.optional(v.string()),
    /** Admin-defined fields for AI to extract from submitted documents. */
    aiExtractionFields: v.optional(v.array(AI_EXTRACTION_FIELD)),
  }).index("by_departmentId", ["departmentId"]),

  reportAssignments: defineTable({
    templateId: v.id("reportTemplates"),
    userId: v.id("users"),
  })
    .index("by_templateId", ["templateId"])
    .index("by_userId", ["userId"]),

  submissions: defineTable({
    templateId: v.id("reportTemplates"),
    userId: v.id("users"),
    periodLabel: v.string(),
    /** Period window in ms, inclusive — see convex/lib/periods.ts. */
    periodStart: v.number(),
    periodEnd: v.number(),
    dueAt: v.number(),
    submittedAt: v.optional(v.number()),
    status: SUBMISSION_STATUS,
    submissionScore: v.optional(v.number()),
    finalScore: v.optional(v.number()),
    /** Validated bank closing balance, carried forward as next period's expected opening balance. */
    bankClosingBalance: v.optional(v.number()),
    /** Ledger (QuickBooks) closing balance for the same period — compared with bankClosingBalance to get the reconciliation variance. */
    ledgerClosingBalance: v.optional(v.number()),
    /** True when submitted automatically by the system (cron/integration), not by a human. */
    isAutoSubmitted: v.optional(v.boolean()),
  })
    .index("by_templateId", ["templateId"])
    .index("by_userId", ["userId"])
    .index("by_templateId_periodLabel", ["templateId", "periodLabel"])
    .index("by_status", ["status"]),

  submissionFiles: defineTable({
    submissionId: v.id("submissions"),
    storageId: v.id("_storage"),
    label: v.string(),
    fileType: FILE_TYPE,
    fileName: v.string(),
    /**
     * The figures a validator's parser pulled out of this file, saved
     * alongside the checklist so the submission page can show what was
     * actually read from the document — not just whether it passed. Absent
     * for a file type reviewed as-is (documentSubmission) or before
     * validation has run yet.
     */
    extracted: v.optional(
      v.object({
        openingBalance: v.optional(v.number()),
        closingBalance: v.optional(v.number()),
        transactionCount: v.number(),
        metadata: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.null()))),
      }),
    ),
  }).index("by_submissionId", ["submissionId"]),

  validationResults: defineTable({
    submissionId: v.id("submissions"),
    score: v.number(),
    summary: v.string(),
    computedAt: v.number(),
  }).index("by_submissionId", ["submissionId"]),

  validationChecklistItems: defineTable({
    validationResultId: v.id("validationResults"),
    title: v.string(),
    status: CHECKLIST_STATUS,
    explanation: v.string(),
    severity: v.string(),
    points: v.number(),
    maxPoints: v.number(),
  }).index("by_validationResultId", ["validationResultId"]),

  departmentScores: defineTable({
    departmentId: v.id("departments"),
    periodLabel: v.string(),
    healthScore: v.number(),
    submissionRate: v.number(),
    qualityScore: v.number(),
    lateCount: v.number(),
    missingCount: v.number(),
    computedAt: v.number(),
  })
    .index("by_departmentId", ["departmentId"])
    .index("by_departmentId_periodLabel", ["departmentId", "periodLabel"]),

  organizationScores: defineTable({
    orgId: v.id("organizations"),
    periodLabel: v.string(),
    healthScore: v.number(),
    computedAt: v.number(),
  })
    .index("by_orgId", ["orgId"])
    .index("by_orgId_periodLabel", ["orgId", "periodLabel"]),

  notifications: defineTable({
    userId: v.id("users"),
    type: v.string(),
    message: v.string(),
    read: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_read", ["userId", "read"]),

  auditLogs: defineTable({
    userId: v.id("users"),
    action: v.string(),
    entityType: v.string(),
    entityId: v.string(),
    createdAt: v.number(),
  }).index("by_userId", ["userId"]),

  integrations: defineTable({
    orgId: v.id("organizations"),
    provider: v.union(
      v.literal("quickbooks"),
      v.literal("resend"),
      v.literal("google_drive"),
      v.literal("google_ai"),
      v.literal("openrouter"),
      v.literal("meta"),
      v.literal("masterfees"),
      v.literal("moneywise")
    ),
    status: v.union(v.literal("active"), v.literal("disconnected")),
    config: v.optional(v.string()), // JSON string of integration-specific configuration
  })
    .index("by_orgId", ["orgId"])
    .index("by_orgId_provider", ["orgId", "provider"]),

  /** Scheduled background jobs that produce and submit reports on their own. */
  automations: defineTable({
    orgId: v.id("organizations"),
    /** Stable identifier of the built-in job this row runs, e.g. "canteenDeviation". */
    kind: v.string(),
    name: v.string(),
    description: v.string(),
    /** Human-readable schedule, e.g. "Daily at 17:00 UTC". */
    schedule: v.string(),
    enabled: v.boolean(),
    /** Report template the generated workbooks are submitted to. */
    outputTemplateId: v.optional(v.id("reportTemplates")),
    /** Job-specific settings as a JSON string (e.g. mailbox addresses to watch, output sheet link). */
    config: v.optional(v.string()),
  }).index("by_orgId", ["orgId"]),

  /**
   * Rows a validator read out of a submission's documents (e.g. each guest on
   * a scanned register), kept so automations can cross-check one report
   * against another without reading the scans again.
   */
  extractedRecords: defineTable({
    orgId: v.id("organizations"),
    submissionId: v.id("submissions"),
    /** What the rows are, e.g. "guestRegister", "receipts", "deposits". */
    kind: v.string(),
    /** The submission's period label — YYYY-MM-DD for daily reports. */
    date: v.string(),
    /** JSON array of rows, shaped per kind (see convex/lib/mew3/types.ts). */
    rows: v.string(),
    extractedAt: v.number(),
  })
    .index("by_submissionId", ["submissionId"])
    .index("by_orgId_kind_date", ["orgId", "kind", "date"]),

  /**
   * MEW3 receipts on their way to MoneyWise as sales. Drafted from each day's
   * receipts; Finance picks the ledger where the receipt doesn't say and approves
   * the day; approved rows are then posted once (keyed by `key`).
   */
  mew3Sales: defineTable({
    orgId: v.id("organizations"),
    date: v.string(),
    /** Sent as MoneyWise's external_reference. */
    key: v.string(),
    receiptNumber: v.union(v.string(), v.null()),
    guestName: v.string(),
    phone: v.union(v.string(), v.null()),
    room: v.union(v.string(), v.null()),
    checkIn: v.union(v.string(), v.null()),
    checkOut: v.union(v.string(), v.null()),
    amount: v.number(),
    ledger: v.union(v.literal("CASH"), v.literal("AIRTEL_MONEY"), v.literal("BANK"), v.null()),
    /** Finance picked the ledger, so a re-read receipt doesn't overwrite it. */
    ledgerChosen: v.optional(v.boolean()),
    status: v.union(
      v.literal("draft"),
      /** Already entered in MoneyWise by hand — nothing to post. */
      v.literal("inMoneyWise"),
      v.literal("skipped"),
      v.literal("approved"),
      v.literal("posted"),
      v.literal("failed"),
    ),
    /** The MoneyWise entry or receipt number recording it. */
    moneywiseRef: v.optional(v.string()),
    error: v.optional(v.string()),
    approvedBy: v.optional(v.id("users")),
    approvedAt: v.optional(v.number()),
    postedAt: v.optional(v.number()),
  })
    .index("by_orgId_date", ["orgId", "date"])
    .index("by_orgId_key", ["orgId", "key"]),

  /** Items (e.g. email message ids) an automation has already handled, so reruns never repeat work. */
  automationProcessed: defineTable({
    automationId: v.id("automations"),
    itemId: v.string(),
    note: v.optional(v.string()),
  }).index("by_automationId_itemId", ["automationId", "itemId"]),

  automationRuns: defineTable({
    automationId: v.id("automations"),
    orgId: v.id("organizations"),
    startedAt: v.number(),
    finishedAt: v.optional(v.number()),
    trigger: v.union(v.literal("schedule"), v.literal("manual"), v.literal("submission")),
    status: v.union(
      v.literal("running"),
      v.literal("success"),
      v.literal("skipped"),
      v.literal("failed"),
    ),
    message: v.string(),
    /** Dates (YYYY-MM-DD) this run produced a report for. */
    datesProcessed: v.array(v.string()),
    /** Submissions created or refreshed by this run. */
    submissionIds: v.array(v.id("submissions")),
  })
    .index("by_automationId", ["automationId"])
    .index("by_orgId", ["orgId"]),

  // One-time, short-lived tokens binding an OAuth `state` param to the org/admin
  // that initiated the connect flow — prevents a caller from completing an OAuth
  // flow with a hand-crafted `state` to link their own third-party account to a
  // different org's integration.
  oauthStates: defineTable({
    token: v.string(),
    orgId: v.id("organizations"),
    provider: v.union(v.literal("quickbooks"), v.literal("google_drive"), v.literal("masterfees"), v.literal("moneywise")),
    expiresAt: v.number(),
    /** PKCE code verifier — stored so the callback can complete the token exchange. */
    codeVerifier: v.optional(v.string()),
  }).index("by_token", ["token"]),

  // ── Agents & master inbox ──────────────────────────────────────────────────

  /** A role-based AI agent (e.g. "Customer Service", "Supervisor") that handles inbox conversations. */
  agents: defineTable({
    orgId: v.id("organizations"),
    name: v.string(),
    /** The role the agent plays, e.g. "Customer Service". Shown as a label in the inbox. */
    title: v.string(),
    /** Free-form system instructions the admin writes for this agent. */
    instructions: v.string(),
    /** OpenRouter model id. */
    model: v.string(),
    /** off = ignore, draft = write a reply for a human to approve, auto = send the reply. */
    mode: v.union(v.literal("off"), v.literal("draft"), v.literal("auto")),
    /** Channels this agent is allowed to handle. */
    channels: v.array(CHANNEL),
    /** Supervisors review escalations from other agents instead of taking new conversations. */
    isSupervisor: v.boolean(),
    /** Where this agent hands a conversation it cannot handle. Empty = a human. */
    escalateToAgentId: v.optional(v.id("agents")),
    /** Label colour in the inbox. */
    color: v.string(),
    createdBy: v.id("users"),
    createdAt: v.number(),
  }).index("by_orgId", ["orgId"]),

  /** A connected messaging account (Gmail mailbox, WhatsApp number, Facebook Page, Instagram account). */
  channelAccounts: defineTable({
    orgId: v.id("organizations"),
    channel: CHANNEL,
    label: v.string(),
    /** Gmail address, WhatsApp phone_number_id, Facebook Page id or Instagram business account id. */
    externalId: v.string(),
    status: v.union(v.literal("active"), v.literal("disconnected")),
    /** JSON: access tokens etc. Never returned to the browser. */
    config: v.optional(v.string()),
    lastSyncAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_orgId", ["orgId"])
    .index("by_channel_externalId", ["channel", "externalId"]),

  /** One conversation with one contact on one channel. */
  inboxThreads: defineTable({
    orgId: v.id("organizations"),
    accountId: v.id("channelAccounts"),
    channel: CHANNEL,
    /** Gmail thread id, WhatsApp wa_id, or Meta sender PSID/IGSID. */
    externalThreadId: v.string(),
    subject: v.optional(v.string()),
    contactName: v.string(),
    /** Email address, phone number or platform id, used to reply. */
    contactHandle: v.string(),
    lastMessageAt: v.number(),
    lastMessagePreview: v.string(),
    lastDirection: v.union(v.literal("in"), v.literal("out")),
    unreadCount: v.number(),
    /** open = nothing pending, needs_human = an agent or rule asked for a person, resolved = closed. */
    status: v.union(v.literal("open"), v.literal("needs_human"), v.literal("resolved")),
    /** The agent that owns this conversation. */
    agentId: v.optional(v.id("agents")),
    /** Whether the latest inbound message has been through an agent. */
    handledUpTo: v.optional(v.number()),
    labels: v.array(v.string()),
  })
    .index("by_orgId_lastMessageAt", ["orgId", "lastMessageAt"])
    .index("by_orgId_status", ["orgId", "status", "lastMessageAt"])
    .index("by_account_externalThread", ["accountId", "externalThreadId"]),

  inboxMessages: defineTable({
    orgId: v.id("organizations"),
    threadId: v.id("inboxThreads"),
    direction: v.union(v.literal("in"), v.literal("out")),
    /** Who wrote it. */
    author: v.union(v.literal("contact"), v.literal("agent"), v.literal("human")),
    agentId: v.optional(v.id("agents")),
    body: v.string(),
    /** Provider message id; used to dedupe inbound messages. */
    externalMessageId: v.optional(v.string()),
    /** draft = waiting for approval, sending/sent/failed = delivery, discarded. Inbound messages are "received". */
    status: v.union(
      v.literal("received"),
      v.literal("draft"),
      v.literal("sending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("discarded"),
    ),
    /** Why the agent wrote this / decided what it did. */
    agentNote: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_threadId_createdAt", ["threadId", "createdAt"])
    .index("by_thread_externalMessageId", ["threadId", "externalMessageId"]),

  /** Audit trail of every agent decision. */
  agentRuns: defineTable({
    orgId: v.id("organizations"),
    threadId: v.id("inboxThreads"),
    agentId: v.id("agents"),
    decision: v.string(),
    model: v.string(),
    error: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_threadId", ["threadId"]),
});
