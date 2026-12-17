import pino from "pino";

export function createOrchPino(name: string): pino.Logger {
  return pino({
    name,
    level: process.env.LOG_LEVEL || "info",
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        'req.headers["sec-websocket-protocol"]',
        "apiKey",
        "*.apiKey",
        "*.*.apiKey",
        "idToken",
        "*.idToken",
        "*.*.idToken",
        "refreshToken",
        "*.refreshToken",
        "*.*.refreshToken",
        "actionToken",
        "*.actionToken",
        "*.*.actionToken",
        "customToken",
        "*.customToken",
        "*.*.customToken",
      ],
      remove: true,
    },
  });
}
