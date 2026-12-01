import { create } from "zustand";
import { platform, type UpdaterStatusSnapshot } from "./platform";

interface UpdaterActions {
  start: () => Promise<void>;
  apply: () => Promise<void>;
}

type UpdaterStore = UpdaterStatusSnapshot & UpdaterActions;

export const useUpdaterStore = create<UpdaterStore>((set) => {
  const impl = platform.updater;
  const initial: UpdaterStatusSnapshot = impl?.getSnapshot() ?? {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };

  if (impl) {
    impl.subscribe((snap) => set(snap));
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
