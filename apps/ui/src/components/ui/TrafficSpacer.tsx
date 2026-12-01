import { IS_WEB } from "../../lib/platform";
import { IS_MAC } from "../../lib/utils";

export function TrafficSpacer() {
  return !IS_WEB && IS_MAC ? <div className="traffic" data-tauri-drag-region /> : null;
}
