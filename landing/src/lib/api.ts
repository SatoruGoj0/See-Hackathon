// Every screen loads and saves data through api(). Signed-in users talk to the server at /api;
// the test account answers the same requests from the browser (see demo.ts).
import { demoApi, DemoError, isDemo } from "./demo";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type ApiInit = { method?: string; body?: unknown };

async function serverApi(path: string, method: string, body: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) {
    // The session check answers {"error":"unauthorized"}; other errors carry a message for people.
    const message = !data?.error || data.error === "unauthorized" ? (res.status === 401 ? "Please sign in" : `Request failed (${res.status})`) : data.error;
    throw new ApiError(res.status, message);
  }
  return data;
}

export async function api<T = unknown>(path: string, init?: ApiInit): Promise<T> {
  if (isDemo()) {
    try {
      return structuredClone(demoApi(path, init?.method ?? "GET", init?.body)) as T;
    } catch (error) {
      if (error instanceof DemoError) throw new ApiError(error.status, error.message);
      throw error;
    }
  }
  return (await serverApi(path, init?.method ?? "GET", init?.body)) as T;
}

/** Uploads a profile photo (a JPEG from squarePhoto) and returns its new URL. */
export async function uploadAvatar(photo: Blob): Promise<string> {
  if (isDemo()) {
    // The test account keeps the photo in the browser as a data URL.
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new ApiError(0, "Couldn't read the photo"));
      reader.readAsDataURL(photo);
    });
    return (await api<{ avatar_url: string }>("/me/avatar", { method: "POST", body: { data_url: dataUrl } })).avatar_url;
  }
  let res: Response;
  try {
    res = await fetch("/api/me/avatar", { method: "POST", credentials: "same-origin", headers: { "content-type": "image/jpeg" }, body: photo });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as { avatar_url?: string; error?: string } | null;
  if (!res.ok || !data?.avatar_url) throw new ApiError(res.status, data?.error ?? `Upload failed (${res.status})`);
  return data.avatar_url;
}
