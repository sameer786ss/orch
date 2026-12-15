import type { ReactNode } from "react";
import { useAuthStore } from "../../lib/auth";
import { runtime } from "../../lib/runtime";
import { GoogleLogo } from "../common/BrandIcons";
import { Button } from "../ui/Button";
import { ShimmerText } from "../ui/Shimmer";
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
      <Button variant="primary" size="xl" disabled={signingIn} aria-busy={signingIn} onClick={() => void signIn()}>
        {!signingIn && <GoogleLogo />}
        <span>{signingIn ? <ShimmerText>Waiting for Google…</ShimmerText> : "Continue with Google"}</span>
      </Button>
      {error && (
        <div className="alert" role="alert">
          <span>{error}</span>
        </div>
      )}
      <p className="screen-legal">
        By continuing you agree to the <ExternalLink href="https://orch.live/terms">Terms of Service</ExternalLink> and
        acknowledge the <ExternalLink href="https://orch.live/privacy">Privacy Policy</ExternalLink>.
      </p>
    </Screen>
  );
}
