/**
 * Turns the proof-of-deposit rows Finance submits into MoneyWise bank statement
 * lines (POST /v1/external-wallets/:id/statement-lines), and picks which
 * MoneyWise external wallet they belong to.
 */
import type { Deposit, PaymentMethod } from "./types";

/** The shape MoneyWise's statement-line import accepts. */
export interface StatementLine {
  date: string;
  description: string;
  reference?: string;
  money_in: number;
  /** Pins the line's identity so sending the same deposit again is a no-op. */
  external_id: string;
}

const SOURCE_LABEL: Record<PaymentMethod, string> = {
  cash: "Cash takings",
  airtel: "Airtel Money",
  mtn: "MTN MoMo",
  moneywise: "MoneyWise",
  bank: "Bank",
  card: "Card",
  other: "Other",
  unknown: "Deposit",
};

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/**
 * One line per deposit. A deposit is money arriving in the destination account, so it is `money_in`.
 * Rows with no usable amount are dropped, since MoneyWise rejects a line that moves no money.
 * The line's identity is its day, position and amount, so a corrected amount arrives as a new line
 * (the earlier import can be removed by its batch id).
 */
export function depositsToStatementLines(day: string, deposits: Deposit[]): StatementLine[] {
  const lines: StatementLine[] = [];
  deposits.forEach((d, i) => {
    const amount = Math.round(Number(d.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) return;
    const date = d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : day;
    const to = d.destination?.trim();
    const line: StatementLine = {
      date,
      description: clip(`MEW3 deposit: ${SOURCE_LABEL[d.source] ?? "Deposit"}${to ? ` to ${to}` : ""} (Kaizen)`, 300),
      money_in: amount,
      external_id: `kaizen:mew3:deposit:${day}:${i}:${amount.toFixed(2)}`,
    };
    const ref = d.reference?.trim();
    if (ref) line.reference = clip(ref, 100);
    lines.push(line);
  });
  return lines;
}

export interface ExternalWalletRef {
  id: string;
  name: string;
}

/**
 * Which MoneyWise external wallet a day's deposits go to: the one configured on the automation,
 * otherwise the single wallet whose name equals the deposits' destination. Never a guess —
 * with no clear match nothing is sent.
 */
export function chooseWallet(
  wallets: ExternalWalletRef[],
  configuredId: string | null,
  deposits: Deposit[],
): { wallet: ExternalWalletRef } | { reason: string } {
  if (configuredId) {
    const w = wallets.find((x) => x.id === configuredId);
    return w ? { wallet: w } : { reason: "The configured MoneyWise external wallet no longer exists." };
  }
  const names = [...new Set(deposits.map((d) => d.destination?.trim().toLowerCase()).filter((n): n is string => !!n))];
  if (names.length !== 1) {
    return { reason: names.length ? "The deposits name more than one destination, so there is no single wallet to send them to." : "The deposits name no destination, and no wallet is configured." };
  }
  const matches = wallets.filter((w) => w.name.trim().toLowerCase() === names[0]);
  if (matches.length === 1) return { wallet: matches[0] };
  return { reason: matches.length ? `More than one MoneyWise wallet is named "${names[0]}".` : `No MoneyWise external wallet is named "${names[0]}", and none is configured.` };
}
