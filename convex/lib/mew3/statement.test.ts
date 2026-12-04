import { describe, expect, it } from "vitest";
import { chooseWallet, depositsToStatementLines } from "./statement";
import type { Deposit } from "./types";

const dep = (o: Partial<Deposit>): Deposit => ({ date: "2026-10-31", amount: 550, source: "cash", destination: "Zanaco", reference: null, ...o });

describe("depositsToStatementLines", () => {
  it("makes one money-in line per deposit with a stable identity", () => {
    const lines = depositsToStatementLines("2026-10-31", [dep({ reference: "SLIP 88" }), dep({ source: "airtel", amount: 900.5, destination: "MoneyWise" })]);
    expect(lines).toEqual([
      { date: "2026-10-31", description: "MEW3 deposit: Cash takings to Zanaco (Kaizen)", reference: "SLIP 88", money_in: 550, external_id: "kaizen:mew3:deposit:2026-10-31:0:550.00" },
      { date: "2026-10-31", description: "MEW3 deposit: Airtel Money to MoneyWise (Kaizen)", money_in: 900.5, external_id: "kaizen:mew3:deposit:2026-10-31:1:900.50" },
    ]);
  });

  it("is deterministic, so a re-send is the same line", () => {
    const a = depositsToStatementLines("2026-10-31", [dep({})]);
    expect(depositsToStatementLines("2026-10-31", [dep({})])).toEqual(a);
  });

  it("falls back to the report day, drops unusable amounts, and caps lengths", () => {
    const lines = depositsToStatementLines("2026-11-01", [
      dep({ date: null }),
      dep({ amount: 0 }),
      dep({ amount: Number.NaN }),
      dep({ amount: -5 }),
      dep({ destination: "X".repeat(400), reference: "R".repeat(200) }),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0].date).toBe("2026-11-01");
    expect(lines[1].description.length).toBe(300);
    expect(lines[1].reference?.length).toBe(100);
  });

  it("keeps the deposit's own date when it has one", () => {
    expect(depositsToStatementLines("2026-11-01", [dep({ date: "2026-10-30" })])[0].date).toBe("2026-10-30");
  });
});

describe("chooseWallet", () => {
  const wallets = [{ id: "w1", name: "Zanaco" }, { id: "w2", name: "MoneyWise" }];

  it("uses the configured wallet", () => {
    expect(chooseWallet(wallets, "w2", [dep({})])).toEqual({ wallet: wallets[1] });
  });

  it("refuses a configured wallet that is gone", () => {
    expect(chooseWallet(wallets, "w9", [dep({})])).toHaveProperty("reason");
  });

  it("matches the single destination by exact name, ignoring case", () => {
    expect(chooseWallet(wallets, null, [dep({ destination: " zanaco " })])).toEqual({ wallet: wallets[0] });
  });

  it("never guesses", () => {
    expect(chooseWallet(wallets, null, [dep({ destination: "Zanaco" }), dep({ destination: "MoneyWise" })])).toHaveProperty("reason");
    expect(chooseWallet(wallets, null, [dep({ destination: null })])).toHaveProperty("reason");
    expect(chooseWallet(wallets, null, [dep({ destination: "Stanbic" })])).toHaveProperty("reason");
    expect(chooseWallet([...wallets, { id: "w3", name: "zanaco" }], null, [dep({})])).toHaveProperty("reason");
  });
});
