import type { ReactNode } from "react";
import { motion } from "motion/react";
import { MOTION_SMOOTH } from "../../lib/motion";
import { DotMatrixBackdrop } from "../common/Backdrops";

export function Screen({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="screen">
      <DotMatrixBackdrop />
      <main className="screen-body">
        <motion.div
          className="screen-content"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={MOTION_SMOOTH}
        >
          <img src="/icon.png" alt="Orch" className="screen-logo" />
          <h1>{title}</h1>
          <p>{subtitle}</p>
          <div className="screen-actions">{children}</div>
        </motion.div>
      </main>
    </div>
  );
}
