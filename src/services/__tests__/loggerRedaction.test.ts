import { describe, it } from "node:test";
import assert from "node:assert/strict";
import pino from "pino";
import { serializeError } from "../logger";

const FAKE_KEY = "tm_fake_apikey_9f3c2a";

function axiosErrorWithApiKey(): Error & {
  config: { url: string; headers: Record<string, string> };
  request: { path: string };
  response: { status: number; data: { detail: string } };
} {
  const url = `https://app.ticketmaster.com/discovery/v2/events.json?apikey=${FAKE_KEY}&city=chicago`;
  const error = new Error(`Request failed: ${url}`) as Error & {
    config: { url: string; headers: Record<string, string> };
    request: { path: string };
    response: { status: number; data: { detail: string } };
  };
  error.name = "AxiosError";
  error.stack = `AxiosError: Request failed\n    at GET ${url}`;
  error.config = {
    url,
    headers: { Authorization: "Bearer secret-token" },
  };
  error.request = { path: `/discovery/v2/events.json?apikey=${FAKE_KEY}` };
  error.response = {
    status: 401,
    data: { detail: `bad key ${FAKE_KEY}` },
  };
  return error;
}

describe("logger apikey redaction", () => {
  it("serializes error details without Ticketmaster apikey or request config", () => {
    const serialized = serializeError(axiosErrorWithApiKey());
    const dumped = JSON.stringify(serialized);

    assert.equal(
      serialized.message?.toString().includes("Request failed"),
      true
    );
    assert.equal(serialized.status, 401);
    assert.equal(dumped.includes(FAKE_KEY), false);
    assert.equal(dumped.includes("apikey=REDACTED"), true);
    assert.equal("config" in serialized, false);
    assert.equal("request" in serialized, false);
    assert.equal("response" in serialized, false);
    assert.equal(dumped.includes("Authorization"), false);
    assert.equal(dumped.includes("secret-token"), false);
  });

  it("does not write the fake apikey when logging an Axios error", () => {
    const lines: string[] = [];
    const testLogger = pino(
      {
        level: "error",
        serializers: { err: serializeError },
      },
      {
        write(chunk: string) {
          lines.push(chunk);
        },
      }
    );

    testLogger.error({ err: axiosErrorWithApiKey() }, "Ticketmaster failed");
    const output = lines.join("");

    assert.equal(output.includes("Ticketmaster failed"), true);
    assert.equal(output.includes("AxiosError"), true);
    assert.equal(output.includes(FAKE_KEY), false);
    assert.equal(output.includes("secret-token"), false);
  });
});
