import { describe, expect, it } from "vitest";
import { DEFAULT_OPENROUTER_MODEL, liveModel } from "./aiModels";

describe("liveModel", () => {
  it("replaces a missing or retired model with the default", () => {
    expect(liveModel(undefined)).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(liveModel("")).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(liveModel("google/gemini-2.5-flash")).toBe(DEFAULT_OPENROUTER_MODEL);
  });

  it("keeps a model that is still served", () => {
    expect(liveModel("~z-ai/glm-flash-latest")).toBe("~z-ai/glm-flash-latest");
  });
});
