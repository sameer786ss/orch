import { updaterSummary, useUpdaterStore } from "../../lib/updater";
import { Icon } from "../ui/Icon";
import { LoadingSpinner } from "../ui/Shimmer";
import { Tooltip } from "../ui/Tooltip";

export function UpdateBadge() {
  const status = useUpdaterStore((s) => s.status);
  const version = useUpdaterStore((s) => s.version);
  const percent = useUpdaterStore((s) => s.percent);
  const error = useUpdaterStore((s) => s.error);
  const apply = useUpdaterStore((s) => s.apply);
  const start = useUpdaterStore((s) => s.start);

  if (status === "downloading" || status === "installing") {
    return (
      <Tooltip content={updaterSummary(status, version, percent)} side="bottom">
        <span className="pill">
          <LoadingSpinner />
          {status === "installing" ? "Restarting…" : percent > 0 && percent < 100 ? `Updating ${percent}%` : "Updating…"}
        </span>
      </Tooltip>
    );
  }
  if (status === "manualUpdate" || status === "readyToRestart") {
    const manual = status === "manualUpdate";
    return (
      <Tooltip
        content={manual ? `Orch v${version} is available. Opens Releases; quit to update.` : `v${version} is ready. Restart to apply.`}
        side="bottom"
      >
        <button type="button" className="pill" data-tone="update" onClick={() => void apply()}>
          <Icon name={manual ? "download" : "refresh"} />
          {manual ? `Update to v${version}` : "Restart to update"}
        </button>
      </Tooltip>
    );
  }
  if (status === "failed") {
    return (
      <Tooltip content={`Update failed: ${error || "Unknown error"}. Click to retry.`} side="bottom">
        <button type="button" className="pill" data-tone="error" onClick={() => void start()}>
          <Icon name="alert" />
          Update failed
        </button>
      </Tooltip>
    );
  }
  return null;
}
