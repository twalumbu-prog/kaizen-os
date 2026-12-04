import { v } from "convex/values";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { chooseWallet, depositsToStatementLines } from "./lib/mew3/statement";
import type { Deposit } from "./lib/mew3/types";

/**
 * Sends MEW3's proof-of-deposit rows to MoneyWise as bank statement lines, where
 * they sit beside the ledger as evidence to reconcile against (MoneyWise's
 * /v1/external-wallets/:id/statement-lines). Runs whenever a day's documents are
 * read or corrected; the destination wallet is the one named in the automation's
 * settings (`mwStatementWalletId`) or the one wallet named like the deposits' destination.
 */

type Outcome = { status: "sent" | "unchanged" | "skipped" | "failed"; message: string };

const pushState = (walletId: string, batchId: string | null, fingerprint: string) => JSON.stringify({ walletId, batchId, fingerprint });

export const pushDeposits = internalAction({
  args: { orgId: v.id("organizations"), date: v.string(), walletId: v.optional(v.string()) },
  handler: async (ctx, { orgId, date, walletId }): Promise<Outcome> => {
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: "skipped", message: "Not a day." };
      const day = await ctx.runQuery(internal.mew3.depositsForDay, { orgId, date });
      if (!day) return { status: "skipped", message: "The MEW3 reconciliation is not enabled." };
      if (!day.rows) return { status: "skipped", message: `${date}: no proof of deposit has been read yet.` };

      const deposits = JSON.parse(day.rows) as Deposit[];
      const lines = depositsToStatementLines(date, deposits);
      if (lines.length === 0) return { status: "skipped", message: `${date}: the proof of deposit has no amounts to send.` };

      let configured: string | null = walletId ?? null;
      if (!configured && day.config) {
        try {
          const c = JSON.parse(day.config) as { mwStatementWalletId?: unknown };
          if (typeof c.mwStatementWalletId === "string" && c.mwStatementWalletId) configured = c.mwStatementWalletId;
        } catch {
          /* settings that are not JSON are ignored */
        }
      }
      const wallets = await ctx.runAction(internal.moneywise.listExternalWallets, { orgId });
      const chosen = chooseWallet(wallets, configured, deposits);
      if ("reason" in chosen) return { status: "skipped", message: `${date}: ${chosen.reason}` };

      const itemId = `mw-deposits:${date}`;
      const fingerprint = JSON.stringify(lines);
      const prior = await ctx.runQuery(internal.mew3.getPushState, { automationId: day.automationId, itemId });
      let previous: { walletId?: string; batchId?: string | null; fingerprint?: string } = {};
      try {
        previous = prior ? JSON.parse(prior) : {};
      } catch {
        previous = {};
      }
      if (previous.fingerprint === fingerprint && previous.walletId === chosen.wallet.id) {
        return { status: "unchanged", message: `${date}: already in MoneyWise (${chosen.wallet.name}).` };
      }

      // A different wallet than last time means the old copy lives elsewhere and is left alone.
      const sent = await ctx.runAction(internal.moneywise.replaceStatementLines, {
        orgId,
        walletId: chosen.wallet.id,
        previousBatchId: previous.walletId === chosen.wallet.id && previous.batchId ? previous.batchId : undefined,
        lines,
      });
      await ctx.runMutation(internal.mew3.savePushState, {
        automationId: day.automationId,
        itemId,
        note: pushState(chosen.wallet.id, sent.batchId, fingerprint),
      });
      return { status: "sent", message: `${date}: sent ${sent.imported} deposit line(s) to ${chosen.wallet.name} in MoneyWise${sent.duplicatesSkipped ? ` (${sent.duplicatesSkipped} already there)` : ""}.` };
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      console.error(`[mew3Push] ${date} failed:`, why);
      return { status: "failed", message: `${date}: ${why.slice(0, 300)}` };
    }
  },
});
