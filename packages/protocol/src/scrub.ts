const SECRET_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g,
  /(?:token|ticket|secret|password|apikey|api_key|authorization)=[^&\s]+/gi,
  /(?:nvapi|sk|tvly|e2b|ghp|gho|ghs|AIza)[A-Za-z0-9_\-]{12,}/g,
];

export function scrubSecretText(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED]");
  }
  return out;
}
