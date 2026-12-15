import { useState } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_EXPAND } from "../../lib/motion";
import type { TaskItemSnapshot } from "../../lib/store";
import { Codicon } from "../ui/Codicon";

export function DockedTasksBar({ tasks }: { tasks: TaskItemSnapshot[] }) {
  const [expanded, setExpanded] = useState(false);
  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const activeTask = tasks.find((t) => t.status === "in_progress") ?? null;
  const pendingTask = tasks.find((t) => t.status === "pending") ?? null;
  const allDone = tasks.length > 0 && completedCount === tasks.length;
  const summaryLabel = activeTask
    ? activeTask.activeForm || activeTask.content
    : allDone
      ? "All tasks completed"
      : pendingTask?.content || "Tasks";

  return (
    <div className="composer-tasks" data-expanded={expanded || undefined}>
      <button
        type="button"
        className="composer-tasks-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="composer-tasks-state">
          {activeTask ? (
            <span className="spinner" />
          ) : (
            <Codicon name={allDone ? "check" : "list-tree"} />
          )}
        </span>
        <span className="composer-tasks-title truncate">{summaryLabel}</span>
        <span className="composer-tasks-count">
          {completedCount}/{tasks.length}
        </span>
        <Codicon
          name="chevron-right"
          className={expanded ? "composer-tasks-chevron open" : "composer-tasks-chevron"}
        />
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <m.div
            key="tasks-list-wrap"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={MOTION_EXPAND}
            style={{ overflow: "hidden" }}
          >
            <ul className="composer-tasks-list">
              {tasks.map((task) => (
                <li key={task.id} className="composer-task-item" data-status={task.status}>
                  <span className="composer-task-mark">
                    {task.status === "completed" ? (
                      <Codicon name="check" />
                    ) : task.status === "in_progress" ? (
                      <span className="spinner" />
                    ) : (
                      <span className="composer-task-dot" />
                    )}
                  </span>
                  <span className="composer-task-text">
                    {task.status === "in_progress" ? task.activeForm || task.content : task.content}
                  </span>
                </li>
              ))}
            </ul>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}
