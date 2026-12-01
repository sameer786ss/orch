import { shell } from "@orch/platform-shell";
import { createOrchdPlatform } from "./orchdClient";
import type { PlatformAdapter } from "./types";

export const platform: PlatformAdapter = createOrchdPlatform(shell);
export { IS_WEB } from "./env";
export type * from "./types";
