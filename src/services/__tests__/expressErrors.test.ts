import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import app from "../../server";

let server: http.Server | null = null;
let baseUrl = "";

async function ensureServer(): Promise<void> {
  if (server) return;
  const listening = await new Promise<http.Server>((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
  server = listening;
  const address = listening.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
}

async function closeServer(): Promise<void> {
  if (!server) return;
  const current = server;
  server = null;
  await new Promise<void>((resolve, reject) => {
    current.close((err) => (err ? reject(err) : resolve()));
  });
}

async function request(
  path: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; json: any; text: string }> {
  await ensureServer();
  const response = await fetch(`${baseUrl}${path}`, {
    method: init?.method || "GET",
    headers: init?.headers,
    body: init?.body,
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

describe("express error handling", () => {
  it("returns JSON 404 for unknown routes and /api/webhook/*", async () => {
    try {
      const unknown = await request("/no-such-route");
      assert.equal(unknown.status, 404);
      assert.equal(unknown.json.error, "Route not found");

      const webhook = await request("/api/webhook/fetch-partner-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cityId: 71, cityName: "chicago" }),
      });
      assert.equal(webhook.status, 404);
      assert.equal(webhook.json.error, "Route not found");
    } finally {
      await closeServer();
    }
  });

  it("returns JSON 400 for malformed JSON", async () => {
    try {
      const response = await request("/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      assert.equal(response.status, 400);
      assert.equal(response.json.error, "Bad request");
    } finally {
      await closeServer();
    }
  });
});
