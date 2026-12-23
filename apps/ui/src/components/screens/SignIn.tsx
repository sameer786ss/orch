import type { ReactNode } from "react";
import { useAuthStore } from "../../lib/auth";
import { runtime } from "../../lib/runtime";
import { GoogleLogo } from "../common/BrandIcons";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { LoadingSpinner } from "../ui/Shimmer";
import { Screen } from "./Screen";

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        void runtime.openExternal(href);
      }}
    >
      {children}
    </a>
  );
}

export function SignIn() {
  const signingIn = useAuthStore((s) => s.signingIn);
  const error = useAuthStore((s) => s.error);
  const signIn = useAuthStore((s) => s.signInWithGoogle);

  return (
    <Screen
      title="Welcome to Orch"
      subtitle={runtime.signInSubtitle}
    >
      <Button variant="primary" size="xl" className="google-btn" disabled={signingIn} aria-busy={signingIn} onClick={() => void signIn()}>
        {signingIn ? <LoadingSpinner /> : <GoogleLogo />}
        <span>{signingIn ? "Waiting for Google…" : "Continue with Google"}</span>
      </Button>
      {error && <Alert message={error} />}
      <p className="screen-legal">
        By continuing you agree to the <ExternalLink href="https://orch.live/terms">Terms of Service</ExternalLink> and
        acknowledge the <ExternalLink href="https://orch.live/privacy">Privacy Policy</ExternalLink>.
      </p>
    </Screen>
  );
}
