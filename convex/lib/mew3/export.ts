/**
 * Helpers for the MEW3 records export (GET /api/mew3/records): who may call it,
 * what range they may ask for, and which reading of a day's document counts.
 */

export const EXPORT_KINDS = ["guestRegister", "receipts", "deposits"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/** Widest range one call may cover — the same window the daily reconciliation looks back over. */
export const MAX_EXPORT_DAYS = 92;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const isRealDate = (s: string) => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export type RangeResult = { ok: true; from: string; to: string; kinds: ExportKind[] } | { ok: false; error: string };

/** Reads and checks ?from=&to=&kind= . `from` defaults to 30 days before `to`; `to` defaults to today (Lusaka time). */
export function parseExportQuery(params: URLSearchParams, now: number = Date.now()): RangeResult {
  const today = new Date(now + 2 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const to = params.get("to") ?? today;
  const from = params.get("from") ?? new Date(Date.parse(`${to}T00:00:00Z`) - 30 * DAY_MS).toISOString().slice(0, 10);
  if (!isRealDate(from)) return { ok: false, error: "`from` must be a date as YYYY-MM-DD" };
  if (!isRealDate(to)) return { ok: false, error: "`to` must be a date as YYYY-MM-DD" };
  if (from > to) return { ok: false, error: "`from` must not be after `to`" };
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS > MAX_EXPORT_DAYS) {
    return { ok: false, error: `Ask for at most ${MAX_EXPORT_DAYS} days at a time` };
  }
  const asked = params.getAll("kind").flatMap((k) => k.split(",")).map((k) => k.trim()).filter(Boolean);
  const bad = asked.find((k) => !(EXPORT_KINDS as readonly string[]).includes(k));
  if (bad) return { ok: false, error: `Unknown kind "${bad}"; use ${EXPORT_KINDS.join(", ")}` };
  return { ok: true, from, to, kinds: asked.length ? (asked as ExportKind[]) : [...EXPORT_KINDS] };
}

/**
 * Compares two strings without stopping at the first difference. Callers pass
 * fixed-length digests, so the length check leaks nothing useful.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Pulls the key out of `Authorization: Bearer <key>` or `X-Api-Key: <key>`. */
export function presentedKey(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim() || null;
  return headers.get("x-api-key")?.trim() || null;
}

export interface StoredRecord {
  kind: string;
  date: string;
  rows: string;
  extractedAt: number;
  submissionId: string;
}

/** A re-submitted document replaces its earlier reading: keep the latest per (kind, date). */
export function latestPerDay<T extends { kind: string; date: string; extractedAt: number }>(records: T[]): T[] {
  const latest = new Map<string, T>();
  for (const r of records) {
    const key = `${r.kind}|${r.date}`;
    const seen = latest.get(key);
    if (!seen || seen.extractedAt < r.extractedAt) latest.set(key, r);
  }
  return [...latest.values()].sort((a, b) => (a.date === b.date ? a.kind.localeCompare(b.kind) : a.date < b.date ? -1 : 1));
}
