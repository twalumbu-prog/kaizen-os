import { ConvexError } from "convex/values";

/**
 * The text to show someone when a request fails. Messages the backend wrote for
 * people arrive as a ConvexError's data, or, through the sign-in route, buried in
 * the message as `Uncaught ConvexError: <text>`, sometimes with that prefix repeated.
 */
export function errorMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (err instanceof ConvexError && typeof err.data === "string") return err.data;
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const wrapped = /(?:Uncaught ConvexError: )+(.+)/.exec(message)?.[1]?.trim();
  if (wrapped) return wrapped.replace(/^"(.*)"$/, "$1");
  return message || fallback;
}
