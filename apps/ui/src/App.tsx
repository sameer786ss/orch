import { useEffect, type ReactNode } from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { ErrorBoundary, type FallbackProps } from "react-error-boundary";
import { useAuthStore } from "./lib/auth";
import { useConnectorsStore } from "./lib/connectors";
import { IS_WEB } from "./lib/env";
import { useCloudEvents } from "./lib/events";
import { native } from "./lib/native";
import { Sentry } from "./lib/sentry";
import { useChatStore } from "./lib/store";
import { useUpdaterStore } from "./lib/updater";
import { useWorkspaceStore } from "./lib/workspaces";
import { Button } from "./components/ui/Button";
import { TooltipProvider } from "./components/ui/Tooltip";
import { FileFinder } from "./components/panel/FileFinder";
import { AccountDialog } from "./components/projects/AccountDialog";
import { NewProjectDialog } from "./components/projects/NewProjectDialog";
import { Frame } from "./components/shell/Frame";
import { TitleBar } from "./components/shell/TitleBar";
import { SignIn } from "./components/screens/SignIn";

function Shell() {
  useCloudEvents();
  useEffect(() => {
    if (IS_WEB) return;
    let unsub: (() => void) | undefined;
    void native
      .onDeepLink((url) => {
        try {
          const parsed = new URL(url);
          if (
            parsed.protocol === "orch:" &&
            parsed.hostname.toLowerCase() === "oauth" &&
            parsed.pathname.replace(/\/+$/, "").toLowerCase() === "/composio"
          ) {
            void useConnectorsStore.getState().handleOAuthCallback(parsed.searchParams);
          }
        } catch {
          // ignore malformed deep link URL
        }
      })
      .then((fn) => {
        unsub = fn;
      });
    return () => unsub?.();
  }, []);
  return (
    <div className="app">
      <Frame />
      <FileFinder />
    </div>
  );
}

function Loading() {
  return (
    <div className="center">
      <span className="spinner" data-size="lg" role="status" aria-label="Loading" />
    </div>
  );
}

function Fatal({ error, resetErrorBoundary }: FallbackProps) {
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
  const initializeAuth = useAuthStore((s) => s.initialize);
  const initializeChat = useChatStore((s) => s.initialize);
  const startUpdater = useUpdaterStore((s) => s.start);
  const workspaceStatus = useWorkspaceStore((s) => s.status);

  useEffect(() => {
    void initializeAuth();
  }, [initializeAuth]);

  useEffect(() => {
    if (!IS_WEB && authStatus !== "loading" && import.meta.env.PROD) void startUpdater();
  }, [authStatus, startUpdater]);

  useEffect(() => {
    if (workspaceStatus === "ready") void initializeChat();
  }, [workspaceStatus, initializeChat]);

  let screen: ReactNode;
  if (authStatus === "loading") screen = <Window><Loading /></Window>;
  else if (authStatus === "signedOut") screen = <Window><SignIn /></Window>;
  else if (workspaceStatus === "loading" || workspaceStatus === "idle") screen = <Window><Loading /></Window>;
  else
    screen = (
      <Window shell>
        <Shell />
      </Window>
    );

  return (
    <>
      {screen}
      <NewProjectDialog />
      <AccountDialog />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary
      FallbackComponent={Fatal}
      onError={(error, info) => {
        Sentry.captureException(error, {
          extra: { componentStack: info.componentStack },
        });
      }}
    >
      <MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict>
          <TooltipProvider delayDuration={400} skipDelayDuration={150} disableHoverableContent>
            <Root />
          </TooltipProvider>
        </LazyMotion>
      </MotionConfig>
    </ErrorBoundary>
  );
}
