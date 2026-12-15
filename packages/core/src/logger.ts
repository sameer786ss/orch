import { PinoLogger } from "@mastra/loggers";
import pino from "pino";

export const ORCH_REDACT_PATHS: string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers['set-cookie']",
  "*.authorization",
  "*.cookie",
  "*.token",
  "*.idToken",
  "*.refreshToken",
  "*.customToken",
  "*.secret",
  "*.apiKey",
  "*.api_key",
  "*.password",
  "*.verifier",
  "*.codeVerifier",
  "*.codeChallenge",
  "*.phone",
  "*.phoneNumber",
  "*.otp",
];

export function createOrchPino(name: string, level = process.env.LOG_LEVEL || "info") {
  return pino({
    name,
    level,
    redact: {
      paths: ORCH_REDACT_PATHS,
      censor: "[Filtered]",
    },
    serializers: {
      err: pino.stdSerializers.err,
      error: pino.stdSerializers.err,
    },
  });
}

export function createOrchLogger(name: string, level = process.env.LOG_LEVEL || "info") {
  return new PinoLogger({
    name,
    level: level as "debug" | "info" | "warn" | "error",
    prettyPrint: false,
    redact: {
      paths: ORCH_REDACT_PATHS,
      censor: "[Filtered]",
    },
    serializers: {
      err: pino.stdSerializers.err,
      error: pino.stdSerializers.err,
    },
  });
}
