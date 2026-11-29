import { describe, expect, it } from "vitest";
import { ENCOURAGEMENT, TOPICS, WOULD_YOU_RATHER } from "@/lib/seeguide";
import { DICTIONARIES, formatWhen, LANGS, resolveLang, translate } from "./index";
import { en } from "./en";

const vars = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("dictionaries", () => {
  const keys = Object.keys(en).sort();

  it.each(LANGS)("%s has exactly the English keys", (lang) => {
    expect(Object.keys(DICTIONARIES[lang]).sort()).toEqual(keys);
  });

  it.each(LANGS)("%s keeps every {placeholder} and has no empty text", (lang) => {
    const dict = DICTIONARIES[lang] as Record<string, string>;
    for (const key of keys) {
      expect(dict[key]?.trim(), `${lang} ${key}`).toBeTruthy();
      expect(vars(dict[key]!), `${lang} ${key}`).toEqual(vars((en as Record<string, string>)[key]!));
    }
  });

  it("every plural key has one/few/many/other", () => {
    const bases = keys.filter((k) => k.endsWith("_other")).map((k) => k.slice(0, -"_other".length));
    expect(bases.length).toBeGreaterThan(0);
    for (const b of bases) for (const form of ["one", "few", "many"]) expect(keys, b).toContain(`${b}_${form}`);
  });
});

describe("translate", () => {
  it("fills placeholders", () => {
    expect(translate("en", "people.you", { name: "Nika" })).toBe("Nika (you)");
    expect(translate("ru", "people.you", { name: "Nika" })).toBe("Nika (ты)");
  });

  it("picks the plural form for the language", () => {
    expect(translate("en", "spaces.members", { count: 1 })).toBe("1 member");
    expect(translate("en", "spaces.members", { count: 3 })).toBe("3 members");
    expect(translate("ru", "spaces.members", { count: 1 })).toBe("1 участник");
    expect(translate("ru", "spaces.members", { count: 3 })).toBe("3 участника");
    expect(translate("ru", "spaces.members", { count: 5 })).toBe("5 участников");
    expect(translate("ru", "spaces.members", { count: 21 })).toBe("21 участник");
    expect(translate("ka", "spaces.members", { count: 5 })).toBe("5 წევრი");
  });

  it("returns the key for an unknown text", () => {
    expect(translate("ka", "no.such.key" as never)).toBe("no.such.key");
  });
});

describe("resolveLang", () => {
  it("uses the chosen language", () => {
    expect(resolveLang("ka", ["en-US"])).toBe("ka");
  });
  it("follows the browser on auto, English otherwise", () => {
    expect(resolveLang("auto", ["ru-RU", "en"])).toBe("ru");
    expect(resolveLang("auto", ["de-DE", "ka-GE"])).toBe("ka");
    expect(resolveLang("auto", ["de-DE", "fr"])).toBe("en");
    expect(resolveLang("auto", [])).toBe("en");
  });
});

describe("formatWhen", () => {
  it("returns the input for a bad date", () => {
    expect(formatWhen("not a date", "en")).toBe("not a date");
  });
});

describe("SEE Guide content", () => {
  it.each(LANGS)("%s has topics, encouragement and Would You Rather pairs", (lang) => {
    for (const mode of ["friendship", "collaboration"] as const) {
      expect(TOPICS[lang][mode].length).toBe(TOPICS.en[mode].length);
      expect(ENCOURAGEMENT[lang][mode].length).toBe(ENCOURAGEMENT.en[mode].length);
    }
    expect(WOULD_YOU_RATHER[lang].length).toBe(WOULD_YOU_RATHER.en.length);
    for (const pair of WOULD_YOU_RATHER[lang]) expect(pair.every((s) => s.trim().length > 0)).toBe(true);
  });
});
