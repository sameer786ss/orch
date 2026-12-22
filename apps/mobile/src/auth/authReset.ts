const resetHandlers = new Set<() => void>();

export function registerAuthResetHandler(handler: () => void): () => void {
  resetHandlers.add(handler);
  return () => {
    resetHandlers.delete(handler);
  };
}

export function runAuthResetHandlers(): void {
  for (const handler of resetHandlers) {
    handler();
  }
}
