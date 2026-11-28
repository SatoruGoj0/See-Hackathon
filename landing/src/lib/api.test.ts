import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, uploadAvatar } from "./api";
import { endDemo } from "./demo";

const respond = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("talking to the server", () => {
  beforeEach(() => { window.localStorage.clear(); endDemo(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("sends JSON to /api and returns the answer", async () => {
    const fetch = respond(200, { ok: true });
    vi.stubGlobal("fetch", fetch);
    await expect(api("/me/notifications", { method: "PATCH", body: { email_digest: false } })).resolves.toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/me/notifications");
    expect(init).toMatchObject({ method: "PATCH", credentials: "same-origin", body: JSON.stringify({ email_digest: false }) });
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("shows the server's message, and a plain one for a missing session", async () => {
    vi.stubGlobal("fetch", respond(400, { error: "Your current password is wrong" }));
    await expect(api("/me/password", { method: "POST", body: {} })).rejects.toMatchObject({ status: 400, message: "Your current password is wrong" });

    vi.stubGlobal("fetch", respond(401, { error: "unauthorized" }));
    await expect(api("/me")).rejects.toMatchObject({ status: 401, message: "Please sign in" });

    vi.stubGlobal("fetch", respond(500, null));
    await expect(api("/me")).rejects.toMatchObject({ status: 500, message: "Request failed (500)" });
  });

  it("says so when the server can't be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const error = await api("/me").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, message: "Can't reach the server. Check your connection." });
  });

  it("uploads a photo as JPEG bytes and returns its new address", async () => {
    const fetch = respond(200, { avatar_url: "/api/avatars/u1?v=2" });
    vi.stubGlobal("fetch", fetch);
    const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" });
    await expect(uploadAvatar(photo)).resolves.toBe("/api/avatars/u1?v=2");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/me/avatar");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("image/jpeg");
    expect(init.body).toBe(photo);
  });

  it("passes on why a photo was refused", async () => {
    vi.stubGlobal("fetch", respond(413, { error: "The photo is too large" }));
    await expect(uploadAvatar(new Blob([]))).rejects.toMatchObject({ status: 413, message: "The photo is too large" });
  });
});
