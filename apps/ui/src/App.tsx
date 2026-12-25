import * as Sentry from "@sentry/react";
import { Suspense, useEffect, useRef, type ReactNode } from "react";
import { useAuthStore } from "./lib/auth";
import { handleConnectorsOAuthCallback } from "./lib/connectors";
import { useCloudEvents } from "./lib/events";
import { lazyWithReload } from "./lib/lazy";
import { runtime } from "./lib/runtime";
import { useUpdaterStore } from "./lib/updater";
import { Button } from "./components/ui/Button";
import { CenterSpinner } from "./components/ui/Shimmer";
import { TooltipProvider } from "./components/ui/Tooltip";
import { useSettings, useShell } from "./components/shell/shellStore";
import { TitleBar } from "./components/shell/TitleBar";

const Frame = lazyWithReload(() => import("./components/shell/Frame").then((m) => ({ default: m.Frame })));
const SignIn = lazyWithReload(() => import("./components/screens/SignIn").then((m) => ({ default: m.SignIn })));
const SettingsDialog = lazyWithReload(() =>
  import("./components/shell/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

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
      <Suspense fallback={<CenterSpinner label="Loading Orch" />}>
        <Frame />
      </Suspense>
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
  const settingsMounted = useSettings((s) => s.hasOpened);

  const updaterStartedRef = useRef(false);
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
    if (runtime.supportsUpdater && authStatus !== "loading" && import.meta.env.PROD && !updaterStartedRef.current) {
      updaterStartedRef.current = true;
      void startUpdater();
    }
  }, [authStatus, startUpdater]);

  const isShell = authStatus === "signedIn";
  let screen: ReactNode;
  if (authStatus === "loading" || autoRedirectWebSignIn) {
    screen = <CenterSpinner label="Loading Orch" />;
  } else if (authStatus === "signedOut") {
    screen = (
      <Suspense fallback={<CenterSpinner label="Loading Orch" />}>
        <SignIn />
      </Suspense>
    );
  } else {
    screen = <Shell />;
  }

  return (
    <>
      <Window shell={isShell}>{screen}</Window>
      {settingsMounted && (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      )}
    </>
  );
}

export default function App() {
  useEffect(() => {
    const raf = requestAnimationFrame(() => runtime.revealWindow());
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <Sentry.ErrorBoundary
      fallback={({ error, resetError }) => (
        <Fatal error={error} resetErrorBoundary={resetError} />
      )}
    >
      <TooltipProvider delayDuration={400} skipDelayDuration={150} disableHoverableContent>
        <Root />
      </TooltipProvider>
    </Sentry.ErrorBoundary>
  );
}
