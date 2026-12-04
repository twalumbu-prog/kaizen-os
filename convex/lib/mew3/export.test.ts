import { describe, expect, it } from "vitest";
import { constantTimeEqual, latestPerDay, parseExportQuery, presentedKey } from "./export";

const q = (s: string) => new URLSearchParams(s);
const NOW = Date.parse("2026-11-03T10:00:00Z");

describe("parseExportQuery", () => {
  it("defaults to the last 30 days, all kinds", () => {
    expect(parseExportQuery(q(""), NOW)).toEqual({
      ok: true,
      from: "2026-10-04",
      to: "2026-11-03",
      kinds: ["guestRegister", "receipts", "deposits"],
    });
  });

  it("reads Lusaka's day, not UTC's, when defaulting `to`", () => {
    const lateUtc = Date.parse("2026-11-03T23:30:00Z"); // already 4 Nov in Lusaka
    const r = parseExportQuery(q(""), lateUtc);
    expect(r.ok && r.to).toBe("2026-11-04");
  });

  it("accepts a range and a comma or repeated list of kinds", () => {
    const r = parseExportQuery(q("from=2026-10-29&to=2026-11-01&kind=deposits,receipts&kind=guestRegister"), NOW);
    expect(r).toEqual({ ok: true, from: "2026-10-29", to: "2026-11-01", kinds: ["deposits", "receipts", "guestRegister"] });
  });

  it.each([
    ["from=2026-13-01", "`from`"],
    ["to=2026-02-30", "`to`"],
    ["from=2026-11-02&to=2026-11-01", "after"],
    ["from=2026-01-01&to=2026-11-01", "at most"],
    ["kind=payroll", "Unknown kind"],
  ])("rejects %s", (query, fragment) => {
    const r = parseExportQuery(q(query), NOW);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(fragment);
  });
});

describe("keys", () => {
  it("reads a bearer token or X-Api-Key", () => {
    expect(presentedKey(new Headers({ authorization: "Bearer abc123" }))).toBe("abc123");
    expect(presentedKey(new Headers({ authorization: "bearer  abc123 " }))).toBe("abc123");
    expect(presentedKey(new Headers({ "x-api-key": "k9" }))).toBe("k9");
    expect(presentedKey(new Headers({ authorization: "Basic xyz" }))).toBeNull();
    expect(presentedKey(new Headers())).toBeNull();
  });

  it("compares in constant time and only equal strings match", () => {
    expect(constantTimeEqual("abcd", "abcd")).toBe(true);
    expect(constantTimeEqual("abcd", "abce")).toBe(false);
    expect(constantTimeEqual("abcd", "abc")).toBe(false);
  });
});

describe("latestPerDay", () => {
  it("keeps the newest reading per kind and day, ordered by date then kind", () => {
    const out = latestPerDay([
      { kind: "guestRegister", date: "2026-11-01", extractedAt: 1, rows: "old" },
      { kind: "guestRegister", date: "2026-11-01", extractedAt: 5, rows: "new" },
      { kind: "deposits", date: "2026-10-31", extractedAt: 2, rows: "d" },
      { kind: "guestRegister", date: "2026-10-31", extractedAt: 2, rows: "g" },
    ]);
    expect(out.map((r) => `${r.date} ${r.kind} ${r.rows}`)).toEqual([
      "2026-10-31 deposits d",
      "2026-10-31 guestRegister g",
      "2026-11-01 guestRegister new",
    ]);
  });
});
