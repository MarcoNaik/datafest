"use client";

import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { OperatorIdentity, WebsiteWithRole } from "@datafest/core";
import { useDashboardClient } from "@/lib/dashboardContext";
import type { WebSessionBootstrapStatus } from "@/lib/fetchDashboardClient";
import { DataFestLogoMark, Icon } from "./Icons";
import frame from "./AdminFrame.module.css";

export type AdminTheme = "dark" | "light" | "system";

const STORAGE_KEY = "datafest.theme";
const SYNC_EVENT = "datafest:theme-sync";
const REQUEST_EVENT = "datafest:theme-request";

type AdminSessionValue = {
  bootstrap: WebSessionBootstrapStatus;
  operator: OperatorIdentity | null;
  websites: WebsiteWithRole[];
  theme: AdminTheme;
  setTheme: (next: AdminTheme) => void;
  refreshBootstrap: () => Promise<WebSessionBootstrapStatus>;
};

const AdminSessionContext = createContext<AdminSessionValue | null>(null);

export function useAdminSession(): AdminSessionValue {
  const ctx = useContext(AdminSessionContext);
  if (!ctx) {
    throw new Error("useAdminSession must be used within AdminFrame.");
  }
  return ctx;
}

function isAdminTheme(value: unknown): value is AdminTheme {
  return value === "dark" || value === "light" || value === "system";
}

function readStoredTheme(): AdminTheme {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isAdminTheme(stored) ? stored : "dark";
  } catch {
    return "dark";
  }
}

function writeStoredTheme(theme: AdminTheme): void {
  if (typeof window === "undefined") return;
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    return;
  }
}

class AdminErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alert" className={frame.errorBox}>
          <p className={frame.errorText}>Something went wrong loading DataFest.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={frame.textAction}
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function AdminHeader({
  pathname,
  theme,
  onToggleTheme,
  onSignOut,
}: {
  pathname: string;
  theme: AdminTheme;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  const isOverview = pathname === "/";
  const isOnboarding = pathname.startsWith("/onboarding");

  return (
    <header className={frame.analyticsNav}>
      <Link href="/" aria-label="DataFest home">
        <DataFestLogoMark size={19} />
        DataFest
      </Link>
      <nav aria-label="Workspace sections">
        <Link href="/" aria-current={isOverview ? "page" : undefined}>
          Analytics
        </Link>
        <Link href="/onboarding" aria-current={isOnboarding ? "page" : undefined}>
          Setup
        </Link>
      </nav>
      <div className={frame.navRight}>
        <button
          type="button"
          className={frame.themeToggle}
          data-theme={theme}
          aria-label="Toggle color theme"
          title="Toggle light or dark theme"
          onClick={onToggleTheme}
        >
          <span className={frame.themeSun} aria-hidden="true">
            <Icon name="sun" size={16} />
          </span>
          <span className={frame.themeMoon} aria-hidden="true">
            <Icon name="moon" size={16} />
          </span>
        </button>
        <button type="button" className={frame.navSignOut} onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </header>
  );
}

function AuthGate({
  isInitialSetup,
  onAuthenticated,
}: {
  isInitialSetup: boolean;
  onAuthenticated: (next: WebSessionBootstrapStatus) => void;
}) {
  const client = useDashboardClient();
  const formId = useId();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const status =
        isInitialSetup && client.signUpInitialOwner
          ? await client.signUpInitialOwner({
              email: normalizedEmail,
              password,
              name: name.trim() || undefined,
            })
          : await client.signIn({
              email: normalizedEmail,
              password,
            });
      onAuthenticated(status);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isInitialSetup
            ? "Could not create owner account."
            : "Invalid email or password.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={frame.authCenterWrap}>
      <section className={frame.authCard}>
        <div className={frame.authBrand}>
          <DataFestLogoMark size={20} />
          <span>DataFest</span>
        </div>
        <h1>{isInitialSetup ? "Create owner account" : "Sign in"}</h1>
        <p>
          {isInitialSetup
            ? "Set up your initial owner credentials to unlock this self-hosted DataFest workspace."
            : "Sign in with your operator email and password to view your analytics."}
        </p>

        <form onSubmit={handleSubmit} className={frame.authForm}>
          {isInitialSetup ? (
            <div className={frame.authField}>
              <label htmlFor={`${formId}-name`}>Name (optional)</label>
              <input
                id={`${formId}-name`}
                type="text"
                autoComplete="name"
                value={name}
                disabled={busy}
                placeholder="Alex Mercer"
                onChange={(e) => setName(e.target.value)}
                className={frame.authInput}
              />
            </div>
          ) : null}

          <div className={frame.authField}>
            <label htmlFor={`${formId}-email`}>Email</label>
            <input
              id={`${formId}-email`}
              type="email"
              inputMode="email"
              autoComplete="email"
              required
              autoFocus={!isInitialSetup}
              value={email}
              disabled={busy}
              placeholder="you@example.com"
              onChange={(e) => setEmail(e.target.value)}
              className={frame.authInput}
            />
          </div>

          <div className={frame.authField}>
            <label htmlFor={`${formId}-password`}>Password</label>
            <input
              id={`${formId}-password`}
              type="password"
              autoComplete={isInitialSetup ? "new-password" : "current-password"}
              required
              minLength={isInitialSetup ? 8 : 1}
              value={password}
              disabled={busy}
              placeholder={isInitialSetup ? "At least 8 characters" : "Enter password"}
              onChange={(e) => setPassword(e.target.value)}
              className={frame.authInput}
            />
          </div>

          {error ? (
            <p role="alert" className={frame.authError}>
              {error}
            </p>
          ) : null}

          <button type="submit" disabled={busy} className={frame.authSubmit}>
            {busy
              ? isInitialSetup
                ? "Creating account..."
                : "Signing in..."
              : isInitialSetup
                ? "Create account & continue"
                : "Sign in"}
          </button>
        </form>
      </section>
    </div>
  );
}

export function AdminFrame({
  children,
  layoutVariant = "auto",
}: {
  children: ReactNode;
  layoutVariant?: "auto" | "dashboard" | "subpage";
}) {
  const client = useDashboardClient();
  const pathname = usePathname() ?? "/";
  const isDashboard =
    layoutVariant === "dashboard" || (layoutVariant === "auto" && pathname === "/");
  const [theme, setThemeState] = useState<AdminTheme>("dark");
  const [mounted, setMounted] = useState(false);
  const [bootstrap, setBootstrap] = useState<WebSessionBootstrapStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshBootstrap = useCallback(async (): Promise<WebSessionBootstrapStatus> => {
    try {
      const next = await client.getSessionStatus();
      setBootstrap(next);
      setLoadError(null);
      return next;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not load session status.";
      setLoadError((prev) => (prev !== null ? message : prev));
      throw err;
    }
  }, [client]);

  useEffect(() => {
    const initial = readStoredTheme();
    setThemeState(initial);
    setMounted(true);
    writeStoredTheme(initial);

    const onSync = (event: Event) => {
      const next = (event as CustomEvent).detail;
      if (isAdminTheme(next)) {
        setThemeState(next);
        writeStoredTheme(next);
      }
    };
    window.addEventListener(SYNC_EVENT, onSync);
    return () => {
      window.removeEventListener(SYNC_EVENT, onSync);
    };
  }, []);

  useEffect(() => {
    let active = true;
    client
      .getSessionStatus()
      .then((res) => {
        if (!active) return;
        setBootstrap(res);
        setLoadError(null);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : "Could not load session status.",
        );
      });
    return () => {
      active = false;
    };
  }, [client]);

  const applyTheme = useCallback((next: AdminTheme) => {
    setThemeState(next);
    writeStoredTheme(next);
    window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: next }));
    window.dispatchEvent(new CustomEvent(REQUEST_EVENT, { detail: next, cancelable: true }));
  }, []);

  const handleToggleTheme = useCallback(() => {
    const isDark =
      theme === "dark" ||
      (theme === "system" &&
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    const next: AdminTheme = isDark ? "light" : "dark";
    applyTheme(next);
  }, [theme, applyTheme]);

  const handleSignOut = useCallback(async () => {
    try {
      await client.signOut();
      await refreshBootstrap();
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not sign out. Try again.",
      );
    }
  }, [client, refreshBootstrap]);

  const sessionValue = useMemo<AdminSessionValue | null>(() => {
    if (!bootstrap) return null;
    return {
      bootstrap,
      operator: bootstrap.operator,
      websites: bootstrap.websites,
      theme,
      setTheme: applyTheme,
      refreshBootstrap,
    };
  }, [bootstrap, theme, applyTheme, refreshBootstrap]);

  return (
    <main
      className={`${frame.adminShell} ${isDashboard ? frame.page : frame.subpage}`}
      data-theme={mounted ? theme : undefined}
    >
      <AdminErrorBoundary>
        {loadError ? (
          <div role="alert" className={frame.errorBox}>
            <h1>Connection error</h1>
            <p className={frame.errorText}>{loadError}</p>
            <button
              type="button"
              onClick={() =>
                void refreshBootstrap().catch((err) => {
                  setLoadError(
                    err instanceof Error
                      ? err.message
                      : "Could not load session status.",
                  );
                })
              }
              className={frame.textAction}
            >
              Try again
            </button>
          </div>
        ) : !bootstrap || !sessionValue ? (
          <p role="status" className={frame.statusBox}>
            Loading workspace...
          </p>
        ) : !bootstrap.authenticated ? (
          bootstrap.mode === "embedded" ? (
            <section className={frame.authBox}>
              <h1>Authentication required</h1>
              <p>Sign in with your host application session to access DataFest.</p>
            </section>
          ) : (
            <AuthGate
              isInitialSetup={Boolean(bootstrap.needsInitialOwnerSetup)}
              onAuthenticated={(next) => {
                setBootstrap(next);
                setLoadError(null);
              }}
            />
          )
        ) : (
          <AdminSessionContext.Provider value={sessionValue}>
            <AdminHeader
              pathname={pathname}
              theme={theme}
              onToggleTheme={handleToggleTheme}
              onSignOut={() => void handleSignOut()}
            />
            {children}
          </AdminSessionContext.Provider>
        )}
      </AdminErrorBoundary>
    </main>
  );
}
