import { describe, expect, it } from "vitest";
import { LIMITS, normalizeInterests } from "../../shared/validation";

const MAX_INTERESTS = LIMITS.interests;
const MAX_INTEREST_LENGTH = LIMITS.interest;

describe("normalizeInterests", () => {
  it("trims custom interests and discards empty entries", () => {
    expect(normalizeInterests(["  Film   photography  ", "", "   ", 42])).toEqual(["Film photography"]);
  });

  it("keeps the first spelling when interests differ only by case", () => {
    expect(normalizeInterests(["Hiking", " hiking ", "HIKING"])).toEqual(["Hiking"]);
  });

  it("limits each interest to 40 characters", () => {
    expect(normalizeInterests(["x".repeat(MAX_INTEREST_LENGTH + 10)])).toEqual(["x".repeat(MAX_INTEREST_LENGTH)]);
  });

  it("keeps at most 12 interests", () => {
    const input = Array.from({ length: MAX_INTERESTS + 3 }, (_, index) => `Interest ${index + 1}`);
    expect(normalizeInterests(input)).toHaveLength(MAX_INTERESTS);
    expect(normalizeInterests(input).at(-1)).toBe(`Interest ${MAX_INTERESTS}`);
  });
});
