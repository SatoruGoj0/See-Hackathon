import { beforeEach, describe, expect, it } from "vitest";
import { demoApi, startDemo } from "./demo";

type Preferences = { city: string | null; connect_internationally: boolean; interests: string[] };
const read = () => demoApi("/me", "GET", undefined) as Preferences;

describe("Out network preferences in the test account", () => {
  beforeEach(() => { window.localStorage.clear(); startDemo(); });

  it("stores the user's own city and lets them clear it", () => {
    demoApi("/me", "PATCH", { city: "  Тбилиси  " });
    expect(read().city).toBe("Тбилиси");
    demoApi("/me", "PATCH", { city: "  " });
    expect(read().city).toBeNull();
  });

  it("requires an explicit opt-in for people from other countries and saves both choices", () => {
    expect(read().connect_internationally).toBe(false);
    demoApi("/me", "PATCH", { connect_internationally: true });
    expect(read().connect_internationally).toBe(true);
    demoApi("/me", "PATCH", { connect_internationally: false });
    expect(read().connect_internationally).toBe(false);
  });

  it("keeps interests when location preferences change", () => {
    demoApi("/me", "PATCH", { interests: ["Керамика", "Бег"] });
    demoApi("/me", "PATCH", { city: "Батуми", connect_internationally: true });
    expect(read().interests).toEqual(["Керамика", "Бег"]);
  });

  it("loads older test profiles without inventing a city or international consent", () => {
    window.localStorage.setItem("see-demo-data", JSON.stringify({ me: { interests: [] } }));
    expect(read().city).toBeNull();
    expect(read().connect_internationally).toBe(false);
  });
});