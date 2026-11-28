import { createFileRoute } from "@tanstack/react-router";

// Development only: passes /api/* to the API server. In production nginx sends /api/ there directly.
async function forward(request: Request) {
  const target = (process.env["SEE_API_URL"] ?? "http://localhost:8787").replace(/\/+$/, "");
  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  const init: RequestInit = { method: request.method, headers, redirect: "manual" };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  try {
    const res = await fetch(`${target}${url.pathname}${url.search}`, init);
    return new Response(res.body, { status: res.status, headers: res.headers });
  } catch {
    return Response.json({ error: "The SEE server isn't reachable" }, { status: 502 });
  }
}

export const Route = createFileRoute("/api/$")({
  server: {
    handlers: { GET: ({ request }) => forward(request), POST: ({ request }) => forward(request), PATCH: ({ request }) => forward(request), DELETE: ({ request }) => forward(request) },
  },
});
