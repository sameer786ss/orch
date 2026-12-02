import { create } from "zustand";
import { native, type UpdaterStatusSnapshot } from "./native";

interface UpdaterActions {
  start: () => Promise<void>;
  apply: () => Promise<void>;
}

export const useUpdaterStore = create<UpdaterStatusSnapshot & UpdaterActions>((set) => {
  const impl = native.updater;
  const initial: UpdaterStatusSnapshot = impl?.getSnapshot() ?? {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };

  if (impl) impl.subscribe((snap) => set(snap));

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
