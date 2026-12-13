import { runtime } from "../../lib/runtime";

export function TrafficSpacer() {
  return runtime.showTrafficSpacer ? <div className="traffic" /> : null;
}
