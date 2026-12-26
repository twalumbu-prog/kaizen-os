/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

/**
 * Who may do what, checked against the real functions: two organizations, and
 * people from one trying to reach the other.
 */
const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts"]);

type Role = "admin" | "manager" | "employee";
const newBackend = () => convexTest(schema, modules);
type T = ReturnType<typeof newBackend>;

async function addUser(t: T, orgId: Id<"organizations">, role: Role, name: string) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { name, email: `${name}@example.test`, selectedOrgId: orgId });
    const profileId = await ctx.db.insert("profiles", { userId, orgId, role, name });
    return { userId, profileId };
  });
}

async function addOrg(t: T, name: string, validatorKey = "documentSubmission") {
  const ids = await t.run(async (ctx) => {
    const orgId = await ctx.db.insert("organizations", { name, inviteCode: `code-${name}` });
    const departmentId = await ctx.db.insert("departments", { orgId, name: "Finance", slug: "finance" });
    const templateId = await ctx.db.insert("reportTemplates", {
      departmentId,
      name: `${name} report`,
      cadence: "weekly",
      validatorKey,
      weight: 1,
      allowSkip: true,
      requiredFiles: [{ label: "Doc", fileTypes: ["pdf"], required: true }],
      validationRules: [],
    });
    return { orgId, departmentId, templateId };
  });
  const admin = await addUser(t, ids.orgId, "admin", `${name}-admin`);
  const manager = await addUser(t, ids.orgId, "manager", `${name}-manager`);
  const employee = await addUser(t, ids.orgId, "employee", `${name}-employee`);
  const { submissionId, fileId, storageId } = await t.run(async (ctx) => {
    const submissionId = await ctx.db.insert("submissions", {
      templateId: ids.templateId,
      userId: employee.userId,
      periodLabel: "P1",
      periodStart: 0,
      periodEnd: 1,
      dueAt: 2,
      status: "pending",
    });
    const storageId = await ctx.storage.store(new Blob(["{}"]));
    const fileId = await ctx.db.insert("submissionFiles", {
      submissionId,
      storageId,
      label: "Doc",
      fileType: "pdf",
      fileName: "a.pdf",
      extracted: { transactionCount: 1, metadata: { total: 5 } },
    });
    return { submissionId, fileId, storageId };
  });
  return { ...ids, admin, manager, employee, submissionId, fileId, storageId };
}

const as = (t: T, user: { userId: Id<"users"> }) => t.withIdentity({ subject: `${user.userId}|session` });

let t: T;
let a: Awaited<ReturnType<typeof addOrg>>;
let b: Awaited<ReturnType<typeof addOrg>>;

beforeEach(async () => {
  vi.useFakeTimers(); // scheduled validation runs must not start
  t = newBackend();
  a = await addOrg(t, "A");
  b = await addOrg(t, "B");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("joining an organization", () => {
  const newUser = () => t.run((ctx) => ctx.db.insert("users", { name: "New", email: "new@example.test" }));
  const profilesOf = (userId: Id<"users">) =>
    t.run((ctx) => ctx.db.query("profiles").withIndex("by_userId", (q) => q.eq("userId", userId)).collect());

  it("lets someone in with the invite code, as an employee", async () => {
    const userId = await newUser();
    await as(t, { userId }).mutation(api.organizations.joinOrgByInviteCode, { inviteCode: " code-A " });
    expect(await profilesOf(userId)).toMatchObject([{ orgId: a.orgId, role: "employee" }]);
  });

  it("refuses the organization's name, and its id once it has a code", async () => {
    const userId = await newUser();
    for (const inviteCode of ["A", a.orgId, "nope", ""]) {
      await expect(
        as(t, { userId }).mutation(api.organizations.joinOrgByInviteCode, { inviteCode }),
      ).rejects.toThrow(/isn't valid/);
    }
    expect(await profilesOf(userId)).toEqual([]);
  });

  it("accepts the id of an organization that has no code yet, until one is generated", async () => {
    await t.run((ctx) => ctx.db.patch(a.orgId, { inviteCode: undefined }));
    expect(await as(t, a.admin).query(api.organizations.getInviteCode, {})).toEqual({ code: a.orgId, isLegacy: true });

    const first = await newUser();
    await as(t, { userId: first }).mutation(api.organizations.joinOrgByInviteCode, { inviteCode: a.orgId });
    expect(await profilesOf(first)).toHaveLength(1);

    await as(t, a.admin).mutation(api.organizations.rotateInviteCode, {});
    const second = await newUser();
    await expect(
      as(t, { userId: second }).mutation(api.organizations.joinOrgByInviteCode, { inviteCode: a.orgId }),
    ).rejects.toThrow(/isn't valid/);
  });

  it("stops the old code working when a new one is generated", async () => {
    await as(t, a.admin).mutation(api.organizations.rotateInviteCode, {});
    const invite = await as(t, a.admin).query(api.organizations.getInviteCode, {});
    expect(invite?.isLegacy).toBe(false);
    expect(invite?.code).not.toBe("code-A");
    const userId = await newUser();
    await expect(
      as(t, { userId }).mutation(api.organizations.joinOrgByInviteCode, { inviteCode: "code-A" }),
    ).rejects.toThrow(/isn't valid/);
  });

  it("shows and changes the code for admins only", async () => {
    for (const person of [a.manager, a.employee]) {
      expect(await as(t, person).query(api.organizations.getInviteCode, {})).toBeNull();
      expect(await as(t, person).query(api.organizations.getPrimary, {})).not.toHaveProperty("inviteCode");
      expect((await as(t, person).query(api.organizations.listMyOrgs, {}))[0]).not.toHaveProperty("inviteCode");
      await expect(as(t, person).mutation(api.organizations.rotateInviteCode, {})).rejects.toThrow(/Requires role/);
    }
  });

  it("rejects a sign-up with a wrong code, or with neither a code nor a name", async () => {
    const userId = await newUser();
    const before = await t.run((ctx) => ctx.db.query("organizations").collect());
    await expect(
      t.mutation(internal.profiles.ensureProfile, { userId, name: "New", inviteCode: "typo" }),
    ).rejects.toThrow(/isn't valid/);
    await expect(t.mutation(internal.profiles.ensureProfile, { userId, name: "New" })).rejects.toThrow(
      /Enter an invite code/,
    );
    expect(await profilesOf(userId)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("organizations").collect())).toHaveLength(before.length);
  });

  it("creates a separate organization when the name is already taken", async () => {
    const userId = await newUser();
    await t.mutation(internal.profiles.ensureProfile, { userId, name: "New", orgName: "A" });
    const [profile] = await profilesOf(userId);
    expect(profile.role).toBe("admin");
    expect(profile.orgId).not.toBe(a.orgId);
  });

  it("does not keep the code on the user", async () => {
    const userId = await t.run((ctx) => ctx.db.insert("users", { name: "New", inviteCode: "code-A" }));
    await t.mutation(internal.profiles.ensureProfile, { userId, name: "New", inviteCode: "code-A" });
    expect(await t.run((ctx) => ctx.db.get(userId))).not.toHaveProperty("inviteCode");
  });
});

describe("changing roles", () => {
  it("works inside the admin's organization", async () => {
    await as(t, a.admin).mutation(api.profiles.setRoleAndDepartment, {
      profileId: a.employee.profileId,
      role: "manager",
      departmentId: a.departmentId,
    });
    expect(await t.run((ctx) => ctx.db.get(a.employee.profileId))).toMatchObject({ role: "manager" });
  });

  it("refuses another organization's people and departments, and non-admins", async () => {
    await expect(
      as(t, a.admin).mutation(api.profiles.setRoleAndDepartment, { profileId: b.employee.profileId, role: "admin" }),
    ).rejects.toThrow(/not found/);
    await expect(
      as(t, a.admin).mutation(api.profiles.setRoleAndDepartment, {
        profileId: a.employee.profileId,
        role: "manager",
        departmentId: b.departmentId,
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      as(t, a.manager).mutation(api.profiles.setRoleAndDepartment, { profileId: a.manager.profileId, role: "admin" }),
    ).rejects.toThrow(/Requires role/);
  });
});

describe("another organization's reports", () => {
  it("can't be read", async () => {
    const admin = as(t, a.admin);
    expect(await admin.query(api.reportTemplates.get, { templateId: b.templateId })).toBeNull();
    expect(await admin.query(api.reportTemplates.listByDepartment, { departmentId: b.departmentId })).toEqual([]);
    expect(await admin.query(api.reportTemplates.listReferenceFiles, { templateId: b.templateId })).toEqual([]);
    expect(await admin.query(api.reportTemplates.getExtractedFields, { templateId: b.templateId })).toEqual([]);
    expect(await admin.query(api.reportAssignments.listForTemplate, { templateId: b.templateId })).toEqual([]);
    await expect(admin.query(api.submissions.getSubmission, { submissionId: b.submissionId })).rejects.toThrow();
    await expect(
      admin.query(api.submissions.listSubmissionsForTemplate, { templateId: b.templateId }),
    ).rejects.toThrow();
  });

  it("can't be changed by an admin of this one", async () => {
    const admin = as(t, a.admin);
    const { templateId, submissionId, fileId, storageId } = b;
    const assignmentId = await t.run((ctx) =>
      ctx.db.insert("reportAssignments", { templateId, userId: b.employee.userId }),
    );
    const attempts: Array<() => Promise<unknown>> = [
      () => admin.mutation(api.reportTemplates.update, { templateId, name: "x" }),
      () =>
        admin.mutation(api.reportTemplates.create, {
          departmentId: b.departmentId,
          name: "x",
          cadence: "weekly",
          validatorKey: "documentSubmission",
          weight: 1,
          requiredFiles: [],
          validationRules: [],
        }),
      () =>
        admin.mutation(api.reportTemplates.setRequiredFileReference, {
          templateId, fileLabel: "Doc", storageId, fileName: "x", fileType: "pdf", kind: "sample",
        }),
      () => admin.mutation(api.reportTemplates.removeRequiredFileReference, { templateId, fileLabel: "Doc" }),
      () => admin.mutation(api.reportAssignments.assign, { templateId, userId: a.employee.userId }),
      () => admin.mutation(api.reportAssignments.assign, { templateId: a.templateId, userId: b.employee.userId }),
      () => admin.mutation(api.reportAssignments.unassign, { assignmentId }),
      () => admin.mutation(api.submissions.getOrCreateCurrentSubmission, { templateId }),
      () => admin.mutation(api.submissions.getOrCreateSubmissionForDueDate, { templateId, dueAt: Date.now() }),
      () => admin.mutation(api.submissions.submitReport, { submissionId, files: [] }),
      () => admin.mutation(api.submissions.updateExtractedMetric, { fileId, key: "total", value: "9" }),
      () => admin.mutation(api.submissions.replaceSubmissionFile, { fileId, storageId, fileName: "x" }),
      () => admin.mutation(api.submissions.deleteSubmissionFile, { fileId }),
      () => admin.mutation(api.submissions.skipPeriod, { templateId, dueAt: Date.now() }),
      () =>
        admin.mutation(api.submissions.skipPeriod, {
          templateId: a.templateId, dueAt: Date.now(), userId: b.employee.userId,
        }),
      () => admin.mutation(api.submissions.unskipPeriod, { submissionId }),
      () => admin.action(api.submissions.revalidateSubmission, { submissionId }),
    ];
    for (const attempt of attempts) {
      await expect(attempt(), attempt.toString()).rejects.toThrow(/not found|isn't a member/);
    }
    expect(await t.run((ctx) => ctx.db.get(submissionId))).toMatchObject({ status: "pending" });
    expect(await t.run((ctx) => ctx.db.get(fileId))).toMatchObject({ fileName: "a.pdf" });
    expect(await t.run((ctx) => ctx.db.get(assignmentId))).not.toBeNull();
  });
});

describe("inside one organization", () => {
  it("still lets admins, managers and the owner act on a submission, but not other employees", async () => {
    const other = await addUser(t, a.orgId, "employee", "A-other");
    const edit = (who: { userId: Id<"users"> }, value: string) =>
      as(t, who).mutation(api.submissions.updateExtractedMetric, { fileId: a.fileId, key: "total", value });
    await edit(a.admin, "6");
    await edit(a.manager, "7");
    await edit(a.employee, "8");
    await expect(edit(other, "9")).rejects.toThrow(/your own reports/);
    expect((await t.run((ctx) => ctx.db.get(a.fileId)))?.extracted?.metadata?.total).toBe(8);
  });

  it("lets an assignee act on a shared report's one submission", async () => {
    const other = await addUser(t, a.orgId, "employee", "A-other");
    await t.run((ctx) => ctx.db.patch(a.templateId, { sharingMode: "shared" }));
    await as(t, a.admin).mutation(api.reportAssignments.assign, { templateId: a.templateId, userId: other.userId });
    await as(t, other).mutation(api.submissions.updateExtractedMetric, { fileId: a.fileId, key: "total", value: "9" });
  });
});

describe("signed out", () => {
  it("can't use submissions, templates or reconciliation files", async () => {
    const calls: Array<() => Promise<unknown>> = [
      () => t.query(api.reportTemplates.get, { templateId: a.templateId }),
      () => t.query(api.submissions.getSubmission, { submissionId: a.submissionId }),
      () => t.mutation(api.submissions.getOrCreateCurrentSubmission, { templateId: a.templateId }),
      () => t.action(api.submissions.revalidateSubmission, { submissionId: a.submissionId }),
      () => t.action(api.zanacoRecon.parseBankFile, { submissionId: a.submissionId }),
      () => t.action(api.zanacoRecon.getMfFileData, { submissionId: a.submissionId }),
      () =>
        t.mutation(api.zanacoReconDb.attachBankStatement, {
          submissionId: a.submissionId, storageId: a.storageId, fileName: "x", fileType: "csv",
        }),
    ];
    for (const call of calls) await expect(call(), call.toString()).rejects.toThrow(/Not authenticated/);
  });
});

describe("Zanaco reconciliation files", () => {
  it("are reachable only through a reconciliation in the caller's organization", async () => {
    const c = await addOrg(t, "C", "zanacoBankRecon");
    await t.run((ctx) =>
      ctx.db.insert("submissionFiles", {
        submissionId: c.submissionId,
        storageId: c.storageId,
        label: "Master Fees Zanaco Data",
        fileType: "csv",
        fileName: "mf.json",
      }),
    );
    const file = (who: { userId: Id<"users"> }, submissionId: Id<"submissions">) =>
      as(t, who).query(internal.zanacoReconDb.authorizedFile, { submissionId, label: "Master Fees Zanaco Data" });
    expect(await file(c.admin, c.submissionId)).toBe(c.storageId);
    await expect(file(a.admin, c.submissionId)).rejects.toThrow(/not found/);
    // Some other report's submission is not a way in either.
    await expect(file(a.admin, a.submissionId)).rejects.toThrow(/not found/);
  });
});

describe("finance data", () => {
  it("is refused to employees before anything is fetched", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const employee = as(t, a.employee);
    await expect(employee.action(api.masterfees.getStudents, {})).rejects.toThrow(/Only managers and admins/);
    await expect(employee.action(api.moneywise.getBalance, {})).rejects.toThrow(/Only managers and admins/);
    await expect(
      as(t, a.manager).action(api.moneywise.createPaymentLink, { amount: 1, currency: "ZMW" }),
    ).rejects.toThrow(/Only admins/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("gives payroll figures only to people assigned to a payroll report", async () => {
    const p = await addOrg(t, "P", "payroll");
    const sync = (who: { userId: Id<"users"> }, submissionId: Id<"submissions">) =>
      as(t, who).action(api.quickbooks.fetchPayrollJournalEntries, { submissionId });
    // Owns the submission (anyone can start one), but was never assigned the report.
    await expect(sync(p.employee, p.submissionId)).rejects.toThrow(/isn't assigned to you/);
    await expect(sync(a.admin, p.submissionId)).rejects.toThrow(/not found/);
    await expect(sync(a.admin, a.submissionId)).rejects.toThrow(/does not use payroll/);
    // Allowed people get past the checks, as far as the missing QuickBooks connection.
    await expect(sync(p.manager, p.submissionId)).rejects.toThrow(/integration not active/);
    await as(t, p.admin).mutation(api.reportAssignments.assign, { templateId: p.templateId, userId: p.employee.userId });
    await expect(sync(p.employee, p.submissionId)).rejects.toThrow(/integration not active/);
  });
});
