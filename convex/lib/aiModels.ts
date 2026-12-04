/**
 * The OpenRouter model used when nothing else is chosen. Picked on 2026-12-04 by reading MEW3's
 * real receipts, guest registers and deposit slips with several models: it matched every amount,
 * receipt number and date, at about half the cost of the other model that did.
 */
export const DEFAULT_OPENROUTER_MODEL = "google/gemini-3.8-flash";

/** Models OpenRouter has stopped serving. Saved settings may still name them. */
const RETIRED = new Set(["google/gemini-2.5-flash"]);

/** The saved model, unless it is missing or no longer served. */
export const liveModel = (saved?: string | null): string => (!saved || RETIRED.has(saved) ? DEFAULT_OPENROUTER_MODEL : saved);
