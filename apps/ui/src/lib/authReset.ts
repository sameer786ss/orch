const authResetHandlers = new Set<() => void>();

export function registerAuthResetHandler(handler: () => void): void {
  authResetHandlers.add(handler);
}

export function runAuthResetHandlers(): void {
  for (const handler of authResetHandlers) {
    handler();
  }
}
