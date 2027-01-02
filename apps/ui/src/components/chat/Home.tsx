import { useAuthStore } from "../../lib/auth";

export function Hero() {
  const name = useAuthStore((s) => s.user?.displayName.split(" ")[0]);
  return (
    <div className="hero">
      <h1>
        What are we <em>shipping</em>
        {name ? `, ${name}` : ""}?
      </h1>
    </div>
  );
}
