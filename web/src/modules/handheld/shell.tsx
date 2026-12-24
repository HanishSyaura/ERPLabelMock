import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, KeyRound, LogOut, Moon, Sun, Volume2, VolumeX, WifiOff, XCircle } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, Outlet, ScrollRestoration, useNavigate } from "react-router";
import { APP_NAME, Logo, LogoIcon } from "@/components/logo";
import { PopMenu } from "@/components/pop-menu";
import { Button } from "@/components/ui";
import { ApiError, pingServer, setConnectionListener, setRequestTimeout } from "@/lib/api";
import { useTheme } from "@/lib/theme";
import { newTxnId } from "@/lib/use-form-error";
import { NotificationBell } from "@/modules/notifications/bell";
import { useAuth } from "@/stores/auth";
import { AuthContext, type AuthValue } from "@/stores/auth-context";
import { InHandheld } from "./context";
import { setSound, signal, soundOn } from "./feedback";
import { handheldLink } from "./links";
import { Alert, Centered, Loading } from "./ui";

/**
 * Handheld app (/hh). Mobile-first, scanner-first, in the look and colour of the
 * web MES. Same API and server rules as the desktop; nothing is committed on the
 * device: every action is a server transaction with an idempotency key, retried
 * with the same key after a network failure.
 */
const DEVICE_KEY = "mes.deviceId";
function ensureDeviceId() {
  try {
    if (!localStorage.getItem(DEVICE_KEY)) localStorage.setItem(DEVICE_KEY, `hh-${newTxnId()}`);
  } catch {
    /* storage unavailable: the server says so when the device is needed */
  }
}
/** Longer than any shop floor transaction may take on the server (15 s). */
const REQUEST_TIMEOUT = 20_000;

/** Lets the handheld be installed on the home screen; only here, not on the web pages. */
function useManifest() {
  useEffect(() => {
    const link = document.createElement("link");
    link.rel = "manifest";
    link.href = "/handheld.webmanifest";
    document.head.append(link);
    return () => link.remove();
  }, []);
}

/** False while the server can't be reached; asks again every few seconds and reloads the records once it is back. */
function useServerUp() {
  const qc = useQueryClient();
  const [up, setUp] = useState(true);
  useEffect(() => {
    setConnectionListener(setUp);
    const off = () => setUp(false);
    const on = () => void pingServer();
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      setConnectionListener(null);
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
    };
  }, []);
  const wasDown = useRef(false);
  useEffect(() => {
    if (up) {
      if (wasDown.current) void qc.invalidateQueries({ queryKey: ["hh"] });
      wasDown.current = false;
      return;
    }
    wasDown.current = true;
    const t = setInterval(() => void pingServer(), 5_000);
    return () => clearInterval(t);
  }, [up, qc]);
  return up;
}

export function HandheldShell() {
  const live = useAuth();
  const theme = useTheme();
  const up = useServerUp();
  useManifest();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.module = "mes";
    return () => void delete root.dataset.module;
  }, []);
  useEffect(() => {
    ensureDeviceId();
    document.title = `${APP_NAME} – Handheld`;
    setRequestTimeout(REQUEST_TIMEOUT);
    return () => setRequestTimeout(null);
  }, []);

  // A session that runs out must not take the form on screen with it: the screen stays as it was
  // (with the rights it had) behind the sign-in, and carries on when the same person is back.
  const last = useRef<AuthValue | null>(null);
  if (live.session) last.current = live;
  else if (live.signedOut) last.current = null;
  const auth = live.session ? live : last.current;

  if (live.loading) return <Loading />;
  if (!auth?.session) return <HandheldLogin />;
  const session = auth.session;
  if (session.user.mustChangePassword) return <Navigate to="/account/password" replace />;
  if (!session.permissions.includes("shopfloor.handheld")) {
    return (
      <Centered>
        <XCircle className="size-12 text-danger" />
        <p className="text-lg font-semibold">This account can't use the handheld app.</p>
        <Button size="lg" onClick={() => void live.signOut()}>
          Sign out
        </Button>
      </Centered>
    );
  }
  return (
    <InHandheld.Provider value={true}>
      <AuthContext.Provider key={session.user.id} value={auth}>
        {/* A new screen starts at the top; Back returns to where the list was. */}
        <ScrollRestoration />
        <div className="flex min-h-full flex-col bg-base-200">
          <header className="sticky top-0 z-20 border-b border-line bg-base-100 pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex h-14 max-w-5xl items-center gap-2 px-3">
              <Link to="/hh?home=1" className="flex h-11 shrink-0 items-center" aria-label="Handheld home">
                <LogoIcon className="size-9 md:hidden" />
                <span className="max-md:hidden">
                  <Logo className="h-8" />
                </span>
              </Link>
              <span className="flex-1" />
              <NotificationBell linkFor={handheldLink} />
              <Menu theme={theme} />
            </div>
          </header>
          {!up && (
            <div role="alert" className="sticky top-14 z-20 bg-error px-4 py-2 text-error-content">
              <p className="mx-auto flex max-w-5xl items-center gap-2 text-sm font-medium">
                <WifiOff className="size-5 shrink-0" /> No connection to the server. Nothing can be saved now; trying again.
              </p>
            </div>
          )}
          <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col p-4">
            <Outlet />
          </main>
        </div>
        {!live.session && <LockScreen username={session.user.username} />}
      </AuthContext.Provider>
    </InHandheld.Provider>
  );
}

function Menu({ theme }: { theme: ReturnType<typeof useTheme> }) {
  const { session, signOut } = useAuth();
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [sound, setSoundState] = useState(soundOn);
  if (!session) return null;
  const row = "flex min-h-12 w-full items-center gap-3 rounded-field px-3 text-base active:bg-base-200";
  return (
    <>
      <button type="button" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} aria-haspopup="menu" aria-expanded={!!anchor} className="btn btn-ghost h-11 max-w-44 gap-1.5 px-2 font-medium">
        <span className="truncate">{session.user.fullName}</span>
        <ChevronDown className="size-4 shrink-0 text-muted" />
      </button>
      {anchor && (
        <PopMenu anchor={anchor} align="right" label="Account" className="w-72" onClose={() => setAnchor(null)}>
          <p className="px-3 py-2 text-sm text-muted">
            {session.user.fullName}, {session.user.employeeNo ?? session.user.username}
          </p>
          <button type="button" className={row} onClick={theme.toggle}>
            {theme.isDark ? <Sun className="size-5" /> : <Moon className="size-5" />} {theme.isDark ? "Light mode" : "Dark mode"}
          </button>
          <button
            type="button"
            className={row}
            onClick={() => {
              setSound(!sound);
              setSoundState(!sound);
              if (!sound) signal(true);
            }}
          >
            {sound ? <Volume2 className="size-5" /> : <VolumeX className="size-5" />} {sound ? "Sound is on" : "Sound is off"}
          </button>
          <button type="button" className={row} onClick={() => navigate("/account/password")}>
            <KeyRound className="size-5" /> Change password
          </button>
          <button type="button" className={`${row} text-error`} onClick={() => void signOut()}>
            <LogOut className="size-5" /> Sign out
          </button>
        </PopMenu>
      )}
    </>
  );
}

/** Over everything, open dialogs too, so it is itself a modal dialog. */
function LockScreen({ username }: { username: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // The dialog itself focuses its first field, the username, where a password would be readable.
    d?.querySelector<HTMLInputElement>('input[type="password"]')?.focus();
    return () => d?.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={(e) => e.preventDefault()} aria-label="Sign in again" className="m-0 h-full max-h-none w-full max-w-none overflow-y-auto bg-base-200 text-base-content">
      <LoginForm username={username} />
    </dialog>
  );
}

const HandheldLogin = () => (
  <div className="h-full bg-base-200">
    <LoginForm />
  </div>
);

function LoginForm({ username: again }: { username?: string }) {
  const { signIn } = useAuth();
  const [username, setUsername] = useState(again ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(username.trim(), password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed.");
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-6 p-4">
      <div className="mesh side flex min-h-40 flex-col justify-between gap-6 p-5">
        <Logo onColour className="h-9 self-start" />
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Handheld</h1>
          <p className="text-sm opacity-90">Machine work, material and quality</p>
        </div>
      </div>
      <form onSubmit={submit} className="space-y-4">
        {again && !error && <Alert tone="info">You were signed out. Sign in to carry on; what you entered is still here.</Alert>}
        {error && <Alert tone="danger">{error}</Alert>}
        <label className="block">
          <span className="mb-1.5 block text-base font-medium">Employee no. / username</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus={!again} autoComplete="username" autoCapitalize="none" className="input h-14 w-full text-lg" placeholder="Scan badge or type" />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-base font-medium">Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={!!again} autoComplete="current-password" className="input h-14 w-full text-lg" />
        </label>
        <Button type="submit" variant="primary" size="xl" className="w-full" disabled={!username.trim() || !password} loading={busy}>
          Sign in
        </Button>
      </form>
    </div>
  );
}
