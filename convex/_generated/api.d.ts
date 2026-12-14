/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as adReports from "../adReports.js";
import type * as adReportsData from "../adReportsData.js";
import type * as adReportsDebug from "../adReportsDebug.js";
import type * as agentRunner from "../agentRunner.js";
import type * as agents from "../agents.js";
import type * as ai from "../ai.js";
import type * as auth from "../auth.js";
import type * as automations from "../automations.js";
import type * as canteenAutomation from "../canteenAutomation.js";
import type * as canteenValidChildren from "../canteenValidChildren.js";
import type * as composio from "../composio.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as departments from "../departments.js";
import type * as drive from "../drive.js";
import type * as fixDuplicateMissingSubmissions from "../fixDuplicateMissingSubmissions.js";
import type * as http from "../http.js";
import type * as inbox from "../inbox.js";
import type * as inboxAccounts from "../inboxAccounts.js";
import type * as inboxChannels from "../inboxChannels.js";
import type * as integrations from "../integrations.js";
import type * as leaderboard from "../leaderboard.js";
import type * as lib_agentDecision from "../lib/agentDecision.js";
import type * as lib_aiExtract from "../lib/aiExtract.js";
import type * as lib_aiModels from "../lib/aiModels.js";
import type * as lib_canteenValidity from "../lib/canteenValidity.js";
import type * as lib_gmailParse from "../lib/gmailParse.js";
import type * as lib_metaWebhook from "../lib/metaWebhook.js";
import type * as lib_mew3_export from "../lib/mew3/export.js";
import type * as lib_mew3_extract from "../lib/mew3/extract.js";
import type * as lib_mew3_fieldValues from "../lib/mew3/fieldValues.js";
import type * as lib_mew3_moneywise from "../lib/mew3/moneywise.js";
import type * as lib_mew3_recon from "../lib/mew3/recon.js";
import type * as lib_mew3_sales from "../lib/mew3/sales.js";
import type * as lib_mew3_statement from "../lib/mew3/statement.js";
import type * as lib_mew3_types from "../lib/mew3/types.js";
import type * as lib_oauthState from "../lib/oauthState.js";
import type * as lib_parsers_adPerformance from "../lib/parsers/adPerformance.js";
import type * as lib_parsers_canteenDeviation from "../lib/parsers/canteenDeviation.js";
import type * as lib_parsers_canteenInventory from "../lib/parsers/canteenInventory.js";
import type * as lib_parsers_canteenReceipt from "../lib/parsers/canteenReceipt.js";
import type * as lib_parsers_canteenRecon from "../lib/parsers/canteenRecon.js";
import type * as lib_parsers_csv from "../lib/parsers/csv.js";
import type * as lib_parsers_excel from "../lib/parsers/excel.js";
import type * as lib_parsers_index from "../lib/parsers/index.js";
import type * as lib_parsers_payrollExtract from "../lib/parsers/payrollExtract.js";
import type * as lib_parsers_payrollRegister from "../lib/parsers/payrollRegister.js";
import type * as lib_parsers_pdf from "../lib/parsers/pdf.js";
import type * as lib_parsers_receipt from "../lib/parsers/receipt.js";
import type * as lib_parsers_zanacoBankXls from "../lib/parsers/zanacoBankXls.js";
import type * as lib_periodSlice from "../lib/periodSlice.js";
import type * as lib_periods from "../lib/periods.js";
import type * as lib_qbExtract from "../lib/qbExtract.js";
import type * as lib_roles from "../lib/roles.js";
import type * as lib_scoring from "../lib/scoring.js";
import type * as lib_socialParse from "../lib/socialParse.js";
import type * as masterfees from "../masterfees.js";
import type * as meta from "../meta.js";
import type * as mew3 from "../mew3.js";
import type * as mew3Push from "../mew3Push.js";
import type * as mew3Recon from "../mew3Recon.js";
import type * as mew3Sales from "../mew3Sales.js";
import type * as mew3Upload from "../mew3Upload.js";
import type * as migrateMultiTenancy from "../migrateMultiTenancy.js";
import type * as moneywise from "../moneywise.js";
import type * as organizations from "../organizations.js";
import type * as profiles from "../profiles.js";
import type * as quickbooks from "../quickbooks.js";
import type * as recruitmentAutomation from "../recruitmentAutomation.js";
import type * as recruitmentData from "../recruitmentData.js";
import type * as reminders from "../reminders.js";
import type * as reportAssignments from "../reportAssignments.js";
import type * as reportTemplates from "../reportTemplates.js";
import type * as resetMay from "../resetMay.js";
import type * as revalidateAll from "../revalidateAll.js";
import type * as scores from "../scores.js";
import type * as scripts from "../scripts.js";
import type * as seed from "../seed.js";
import type * as seedAgentsTest from "../seedAgentsTest.js";
import type * as seedBlueOpus from "../seedBlueOpus.js";
import type * as seedTwalumbu from "../seedTwalumbu.js";
import type * as seedZanacoBankRecon from "../seedZanacoBankRecon.js";
import type * as seeds_adPerformanceTemplate from "../seeds/adPerformanceTemplate.js";
import type * as seeds_addAdAccount from "../seeds/addAdAccount.js";
import type * as submissions from "../submissions.js";
import type * as validationRunner from "../validationRunner.js";
import type * as validators_adPerformance from "../validators/adPerformance.js";
import type * as validators_bankReconciliation from "../validators/bankReconciliation.js";
import type * as validators_canteenDeviation from "../validators/canteenDeviation.js";
import type * as validators_canteenSalesRecon from "../validators/canteenSalesRecon.js";
import type * as validators_canteenValidChildren from "../validators/canteenValidChildren.js";
import type * as validators_documentSubmission from "../validators/documentSubmission.js";
import type * as validators_mew3DailyRecon from "../validators/mew3DailyRecon.js";
import type * as validators_mew3Documents from "../validators/mew3Documents.js";
import type * as validators_payroll from "../validators/payroll.js";
import type * as validators_registry from "../validators/registry.js";
import type * as validators_statutoryReceipts from "../validators/statutoryReceipts.js";
import type * as validators_types from "../validators/types.js";
import type * as zanacoRecon from "../zanacoRecon.js";
import type * as zanacoReconDb from "../zanacoReconDb.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  adReports: typeof adReports;
  adReportsData: typeof adReportsData;
  adReportsDebug: typeof adReportsDebug;
  agentRunner: typeof agentRunner;
  agents: typeof agents;
  ai: typeof ai;
  auth: typeof auth;
  automations: typeof automations;
  canteenAutomation: typeof canteenAutomation;
  canteenValidChildren: typeof canteenValidChildren;
  composio: typeof composio;
  crons: typeof crons;
  dashboard: typeof dashboard;
  departments: typeof departments;
  drive: typeof drive;
  fixDuplicateMissingSubmissions: typeof fixDuplicateMissingSubmissions;
  http: typeof http;
  inbox: typeof inbox;
  inboxAccounts: typeof inboxAccounts;
  inboxChannels: typeof inboxChannels;
  integrations: typeof integrations;
  leaderboard: typeof leaderboard;
  "lib/agentDecision": typeof lib_agentDecision;
  "lib/aiExtract": typeof lib_aiExtract;
  "lib/aiModels": typeof lib_aiModels;
  "lib/canteenValidity": typeof lib_canteenValidity;
  "lib/gmailParse": typeof lib_gmailParse;
  "lib/metaWebhook": typeof lib_metaWebhook;
  "lib/mew3/export": typeof lib_mew3_export;
  "lib/mew3/extract": typeof lib_mew3_extract;
  "lib/mew3/fieldValues": typeof lib_mew3_fieldValues;
  "lib/mew3/moneywise": typeof lib_mew3_moneywise;
  "lib/mew3/recon": typeof lib_mew3_recon;
  "lib/mew3/sales": typeof lib_mew3_sales;
  "lib/mew3/statement": typeof lib_mew3_statement;
  "lib/mew3/types": typeof lib_mew3_types;
  "lib/oauthState": typeof lib_oauthState;
  "lib/parsers/adPerformance": typeof lib_parsers_adPerformance;
  "lib/parsers/canteenDeviation": typeof lib_parsers_canteenDeviation;
  "lib/parsers/canteenInventory": typeof lib_parsers_canteenInventory;
  "lib/parsers/canteenReceipt": typeof lib_parsers_canteenReceipt;
  "lib/parsers/canteenRecon": typeof lib_parsers_canteenRecon;
  "lib/parsers/csv": typeof lib_parsers_csv;
  "lib/parsers/excel": typeof lib_parsers_excel;
  "lib/parsers/index": typeof lib_parsers_index;
  "lib/parsers/payrollExtract": typeof lib_parsers_payrollExtract;
  "lib/parsers/payrollRegister": typeof lib_parsers_payrollRegister;
  "lib/parsers/pdf": typeof lib_parsers_pdf;
  "lib/parsers/receipt": typeof lib_parsers_receipt;
  "lib/parsers/zanacoBankXls": typeof lib_parsers_zanacoBankXls;
  "lib/periodSlice": typeof lib_periodSlice;
  "lib/periods": typeof lib_periods;
  "lib/qbExtract": typeof lib_qbExtract;
  "lib/roles": typeof lib_roles;
  "lib/scoring": typeof lib_scoring;
  "lib/socialParse": typeof lib_socialParse;
  masterfees: typeof masterfees;
  meta: typeof meta;
  mew3: typeof mew3;
  mew3Push: typeof mew3Push;
  mew3Recon: typeof mew3Recon;
  mew3Sales: typeof mew3Sales;
  mew3Upload: typeof mew3Upload;
  migrateMultiTenancy: typeof migrateMultiTenancy;
  moneywise: typeof moneywise;
  organizations: typeof organizations;
  profiles: typeof profiles;
  quickbooks: typeof quickbooks;
  recruitmentAutomation: typeof recruitmentAutomation;
  recruitmentData: typeof recruitmentData;
  reminders: typeof reminders;
  reportAssignments: typeof reportAssignments;
  reportTemplates: typeof reportTemplates;
  resetMay: typeof resetMay;
  revalidateAll: typeof revalidateAll;
  scores: typeof scores;
  scripts: typeof scripts;
  seed: typeof seed;
  seedAgentsTest: typeof seedAgentsTest;
  seedBlueOpus: typeof seedBlueOpus;
  seedTwalumbu: typeof seedTwalumbu;
  seedZanacoBankRecon: typeof seedZanacoBankRecon;
  "seeds/adPerformanceTemplate": typeof seeds_adPerformanceTemplate;
  "seeds/addAdAccount": typeof seeds_addAdAccount;
  submissions: typeof submissions;
  validationRunner: typeof validationRunner;
  "validators/adPerformance": typeof validators_adPerformance;
  "validators/bankReconciliation": typeof validators_bankReconciliation;
  "validators/canteenDeviation": typeof validators_canteenDeviation;
  "validators/canteenSalesRecon": typeof validators_canteenSalesRecon;
  "validators/canteenValidChildren": typeof validators_canteenValidChildren;
  "validators/documentSubmission": typeof validators_documentSubmission;
  "validators/mew3DailyRecon": typeof validators_mew3DailyRecon;
  "validators/mew3Documents": typeof validators_mew3Documents;
  "validators/payroll": typeof validators_payroll;
  "validators/registry": typeof validators_registry;
  "validators/statutoryReceipts": typeof validators_statutoryReceipts;
  "validators/types": typeof validators_types;
  zanacoRecon: typeof zanacoRecon;
  zanacoReconDb: typeof zanacoReconDb;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
