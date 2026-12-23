import type { ReactNode } from "react";
import { EmberField } from "../common/Backdrops";

export function Screen({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="screen">
      <EmberField className="screen-field" />
      <main className="screen-body">
        <div className="screen-content">
          <img src="/icon.png" alt="Orch" className="screen-logo" />
          <h1>{title}</h1>
          <p>{subtitle}</p>
          <div className="screen-actions">{children}</div>
        </div>
      </main>
    </div>
  );
}
