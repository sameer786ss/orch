import { create } from "zustand";
import { runtime, type UpdaterStatusSnapshot } from "./runtime";
import { captureSentryMessage } from "./sentry";

interface UpdaterActions {
  start: () => Promise<void>;
  apply: () => Promise<void>;
}

export const useUpdaterStore = create<UpdaterStatusSnapshot & UpdaterActions>((set) => {
  const impl = runtime.updater;
  const initial: UpdaterStatusSnapshot = impl?.getSnapshot() ?? {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };

  let lastReportedError: string | null = null;
  if (impl) {
    impl.subscribe((snap) => {
      if (snap.status === "failed" && snap.error && snap.error !== lastReportedError) {
        lastReportedError = snap.error;
        captureSentryMessage(snap.error, {
          area: "updater",
          action: "status_error",
          level: "error",
          extra: { version: snap.version },
        });
      }
      set(snap);
    });
  }

  return {
    ...initial,
    start: async () => {
      await impl?.start();
    },
    apply: async () => {
      await impl?.apply();
    },
  };
});

export function updaterSummary(
  status: UpdaterStatusSnapshot["status"],
  version: string,
  percent: number,
): string {
  switch (status) {
    case "readyToRestart":
      return `Version ${version} is ready`;
    case "manualUpdate":
    case "available":
      return `Version ${version} is available`;
    case "downloading":
    case "installing":
      return `Downloading ${version} · ${percent}%`;
    case "failed":
      return "Update failed";
    case "checking":
      return "Checking for updates…";
    default:
      return "Up to date";
  }
}
