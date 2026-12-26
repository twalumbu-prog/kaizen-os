import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { errorMessage } from "../lib/error-message";

describe("errorMessage", () => {
  it("uses a ConvexError's own text", () => {
    expect(errorMessage(new ConvexError("Not valid"))).toBe("Not valid");
  });

  it("drops the prefix however many times it is repeated", () => {
    expect(errorMessage(new Error("Uncaught ConvexError: Not valid"))).toBe("Not valid");
    expect(errorMessage(new Error("[Request ID: 1] Server Error\nUncaught ConvexError: Uncaught ConvexError: Not valid\n    at x"))).toBe("Not valid");
  });

  it("falls back to the plain message, then a general one", () => {
    expect(errorMessage(new Error("Offline"))).toBe("Offline");
    expect(errorMessage(undefined)).toBe("Something went wrong. Please try again.");
  });
});
