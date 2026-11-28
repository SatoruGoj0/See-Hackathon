import { beforeEach, describe, expect, it } from "vitest";
import * as preferences from "./preferences";

// Settings are read from localStorage each time it changes, so the tests just write to it.
const load = async () => preferences;
const html = () => document.documentElement;
const setSystemDark = (dark: boolean) => {
  window.matchMedia = ((query: string) => ({
    matches: dark && query.includes("dark"), media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
};

describe("device settings", () => {
  beforeEach(() => {
    window.localStorage.clear();
    html().className = "";
    setSystemDark(false);
  });

  it("starts with the defaults", async () => {
    const { getPreferences, DEFAULT_PREFERENCES } = await load();
    expect(getPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES).toMatchObject({ theme: "system", enterToSend: true, browserNotifications: false });
  });

  it("saves a change and puts it on the page", async () => {
    const { setPreferences, getPreferences, PREFERENCES_KEY } = await load();
    setPreferences({ theme: "dark", largeText: true });
    expect(getPreferences()).toMatchObject({ theme: "dark", largeText: true, reduceMotion: false });
    expect(JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) ?? "{}")).toMatchObject({ theme: "dark", largeText: true });
    expect(html().classList.contains("dark")).toBe(true);
    expect(html().classList.contains("text-large")).toBe(true);
    expect(html().style.colorScheme).toBe("dark");

    setPreferences({ theme: "light", largeText: false, reduceMotion: true });
    expect(html().classList.contains("dark")).toBe(false);
    expect(html().classList.contains("text-large")).toBe(false);
    expect(html().classList.contains("reduce-motion")).toBe(true);
  });

  it("follows the system theme when set to System", async () => {
    setSystemDark(true);
    const { applyPreferences, getPreferences } = await load();
    applyPreferences(getPreferences());
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("falls back to the defaults when the stored value is broken", async () => {
    window.localStorage.setItem("see-preferences", "{not json");
    const { getPreferences, DEFAULT_PREFERENCES } = await load();
    expect(getPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  it("keeps settings saved by an older version and fills in new ones", async () => {
    window.localStorage.setItem("see-preferences", JSON.stringify({ theme: "dark" }));
    const { getPreferences } = await load();
    expect(getPreferences()).toMatchObject({ theme: "dark", largeText: false, enterToSend: true });
  });

  // The script in <head> must give the same result as applyPreferences, or the page would flash.
  it.each([
    [{ theme: "dark", largeText: true }, false],
    [{ theme: "light", reduceMotion: true }, true],
    [{ theme: "system" }, true],
    [{ theme: "system" }, false],
    [{}, false],
  ])("the early script matches the app for %j (system dark: %s)", async (stored, systemDark) => {
    setSystemDark(systemDark);
    window.localStorage.setItem("see-preferences", JSON.stringify(stored));
    const { PREFERENCES_BOOT_SCRIPT, applyPreferences, getPreferences } = await load();
    new Function(PREFERENCES_BOOT_SCRIPT)();
    const early = [html().className, html().style.colorScheme];
    html().className = "";
    applyPreferences(getPreferences());
    expect([html().className, html().style.colorScheme]).toEqual(early);
  });
});
