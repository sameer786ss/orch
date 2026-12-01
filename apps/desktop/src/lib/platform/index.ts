import { platform as impl } from "@orch/platform-impl";
import type { PlatformAdapter } from "./types";

export const platform: PlatformAdapter = impl;
export { IS_WEB } from "./env";
export type * from "./types";
