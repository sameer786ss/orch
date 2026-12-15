import pino from "pino";

export function createOrchPino(name: string): pino.Logger {
  return pino({
    name,
    level: process.env.LOG_LEVEL || "info",
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "*.apiKey",
        "*.idToken",
        "*.refreshToken",
      ],
      remove: true,
    },
  });
}
