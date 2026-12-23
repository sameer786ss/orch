import { Suspense, useEffect, type ReactNode } from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { useAuthStore } from "./lib/auth";
import { handleConnectorsOAuthCallback } from "./lib/connectors";
import { useCloudEvents } from "./lib/events";
import { lazyWithReload } from "./lib/lazy";
import { runtime } from "./lib/runtime";
import { Sentry } from "./lib/sentry";
import { useUpdaterStore } from "./lib/updater";
import { Button } from "./components/ui/Button";
import { LoadingSpinner } from "./components/ui/Shimmer";
import { TooltipProvider } from "./components/ui/Tooltip";
import { CloudWorkspaceDialog } from "./components/composer/WorkspacePicker";
import { CommandPalette } from "./components/shell/CommandPalette";
import { SettingsDialog } from "./components/shell/SettingsDialog";
import { useShell } from "./components/shell/shellStore";
import { TitleBar } from "./components/shell/TitleBar";

const Frame = lazyWithReload(() => import("./components/shell/Frame").then((m) => ({ default: m.Frame })));
const SignIn = lazyWithReload(() => import("./components/screens/SignIn").then((m) => ({ default: m.SignIn })));

function Shell() {
  useCloudEvents();
  useEffect(() => {
    return runtime.onConnectorCallback((params) => {
      void handleConnectorsOAuthCallback(params).then((err) => {
        if (err) useShell.getState().setView("integrations");
      });
    });
  }, []);
  return (
    <div className="app">
      <Suspense fallback={<Loading />}>
        <Frame />
      </Suspense>
      <CommandPalette />
      <CloudWorkspaceDialog />
    </div>
  );
}

function Loading() {
  return (
    <div className="center">
      <LoadingSpinner size={24} label="Loading Orch" />
    </div>
  );
}

function Fatal({
  error,
  resetErrorBoundary,
}: {
  error: unknown;
  resetErrorBoundary: () => void;
}) {
  const err = error instanceof Error ? error : new Error(String(error));

  return (
    <Window>
      <div className="center">
        <div className="fatal" role="alert">
          <h2>Something went wrong</h2>
          <p>{err.message}</p>
          <Button variant="subtle" onClick={resetErrorBoundary}>
            Try again
          </Button>
        </div>
      </div>
    </Window>
  );
}

function Window({ shell = false, children }: { shell?: boolean; children: ReactNode }) {
  return (
    <div className="window">
      <TitleBar shell={shell} />
      <div className="window-body">{children}</div>
    </div>
  );
}

function Root() {
  const authStatus = useAuthStore((s) => s.status);
  const authError = useAuthStore((s) => s.error);
  const manualSignOut = useAuthStore((s) => s.manualSignOut);
  const initializeAuth = useAuthStore((s) => s.initialize);
  const signInWithGoogle = useAuthStore((s) => s.signInWithGoogle);
  const startUpdater = useUpdaterStore((s) => s.start);
  const autoRedirectWebSignIn =
    runtime.kind === "web" && authStatus === "signedOut" && !authError && !manualSignOut;

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    if (autoRedirectWebSignIn) {
      void signInWithGoogle();
    }
  }, [autoRedirectWebSignIn, signInWithGoogle]);

  useEffect(() => {
    if (runtime.supportsUpdater && authStatus !== "loading" && import.meta.env.PROD) {
      void startUpdater();
    }
  }, [authStatus, startUpdater]);

  let screen: ReactNode;
  if (authStatus === "loading" || autoRedirectWebSignIn) screen = <Window><Loading /></Window>;
  else if (authStatus === "signedOut") {
    screen = (
      <Window>
        <Suspense fallback={<Loading />}>
          <SignIn />
        </Suspense>
      </Window>
    );
  } else {
    screen = (
      <Window shell>
        <Shell />
      </Window>
    );
  }

  return (
    <>
      {screen}
      <SettingsDialog />
    </>
  );
}

export default function App() {
  return (
    <Sentry.ErrorBoundary
      fallback={({ error, resetError }) => (
        <Fatal error={error} resetErrorBoundary={resetError} />
      )}
    >
      <MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict>
          <TooltipProvider delayDuration={400} skipDelayDuration={150} disableHoverableContent>
            <Root />
          </TooltipProvider>
        </LazyMotion>
      </MotionConfig>
    </Sentry.ErrorBoundary>
  );
}
