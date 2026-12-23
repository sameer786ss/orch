import { useAuthStore } from "../../lib/auth";

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Up late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Hero() {
  const name = useAuthStore((s) => s.user?.displayName.split(" ")[0]);
  return (
    <div className="hero">
      <h1>
        {greeting()}
        {name ? `, ${name}` : ""}. What are we <em>shipping</em>?
      </h1>
      <p>Orch plans, edits, runs and checks its work. You approve what matters.</p>
    </div>
  );
}
