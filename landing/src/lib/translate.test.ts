import { describe, expect, it } from "vitest";
import { needsTranslation } from "./translate";

describe("needsTranslation", () => {
  it("skips English text when targetLang is en and flags non-Latin scripts", () => {
    expect(needsTranslation("Hey everyone, coffee at Stamba at 7? 👋", "en")).toBe(false);
    expect(needsTranslation("12345 🎉", "en")).toBe(false);
    expect(needsTranslation("გამარჯობა, შევხვდეთ სტამბაში!", "en")).toBe(true);
    expect(needsTranslation("Привет! Встретимся в 7?", "en")).toBe(true);
  });

  it("skips predominantly Georgian text when targetLang is ka and translates English/Russian", () => {
    expect(needsTranslation("გამარჯობა, ყავაზე შევხვდეთ?", "ka")).toBe(false);
    expect(needsTranslation("Hey, coffee at Stamba?", "ka")).toBe(true);
    expect(needsTranslation("Привет, встретимся?", "ka")).toBe(true);
  });

  it("skips predominantly Cyrillic text when targetLang is ru and translates English/Georgian", () => {
    expect(needsTranslation("Привет! Как дела?", "ru")).toBe(false);
    expect(needsTranslation("Hey, how are you?", "ru")).toBe(true);
    expect(needsTranslation("გამარჯობა!", "ru")).toBe(true);
  });
});
