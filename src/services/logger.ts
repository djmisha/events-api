import pino from "pino";

const APIKEY_PATTERN = /apikey=[^&\s"'\\]*/gi;

function redactApiKey(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(APIKEY_PATTERN, "apikey=REDACTED");
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactApiKey(item));
  }
  if (value !== null && typeof value === "object") {
    const redacted: Record<string, unknown> = {};
    Object.entries(value as Record<string, unknown>).forEach(
      ([key, nested]) => {
        redacted[key] = redactApiKey(nested);
      }
    );
    return redacted;
  }
  return value;
}

function serializeError(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return { message: String(redactApiKey(String(value))) };
  }
  const e = value as Record<string, any>;
  if (e.type === "entity.parse.failed") {
    return { type: e.type, status: 400, message: "Invalid JSON body" };
  }
  const out: Record<string, unknown> = {};
  ["name", "type", "message", "code", "details", "hint", "stack"].forEach(
    (key) => {
      if (e[key] !== undefined) out[key] = redactApiKey(e[key]);
    }
  );
  const status = e.response?.status ?? e.status;
  if (status !== undefined) out.status = status;
  return out;
}

const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  serializers: { err: serializeError },
  transport:
    process.env.NODE_ENV === "development"
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "SYS:standard",
          },
        }
      : undefined,
});

export { serializeError };
export default logger;
