import { createDesktopRuntime } from "./runtime/desktop";
import { createWebRuntime } from "./runtime/web";

export type {
  AppRuntime,
  AuthRuntime,
  AuthRuntimeCallbacks,
  RuntimeAppView,
  UpdaterRuntime,
  UpdaterStatusSnapshot,
} from "./runtime/types";

export const runtime = __ORCH_IS_WEB__ ? createWebRuntime() : createDesktopRuntime();
