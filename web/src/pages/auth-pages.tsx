import { CircleAlert, ClipboardCheck, Eye, EyeOff, Factory, FileText, FlaskConical, KeyRound, LogIn, Network } from "lucide-react";
import { useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { Logo } from "@/components/logo";
import { PageHeader } from "@/components/common";
import { Button, Card, Field, Input } from "@/components/ui";
import { MODULES_PATH } from "@/config/navigation";
import { SHOW_SAMPLE } from "@/config/features";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/stores/auth";
import { useToast } from "@/stores/toast";

const AREAS_OF_WORK = [
  { label: "Master Card", icon: FileText },
  { label: "Planning", icon: Network },
  { label: "Shopfloor", icon: Factory },
  { label: "QC", icon: ClipboardCheck },
  ...(SHOW_SAMPLE ? [{ label: "Sample", icon: FlaskConical }] : []),
];

/** Pages before the app opens: a panel in the MES colour beside the form (the form alone on small screens). */
function AuthLayout({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  // Before the first paint too: the focused field would otherwise start the button in the default colour.
  useState(() => (document.documentElement.dataset.module = "mes"));
  useLayoutEffect(() => {
    document.documentElement.dataset.module = "mes";
    return () => void delete document.documentElement.dataset.module;
  }, []);
  return (
    <div className="shell flex min-h-full gap-2 p-2">
      <aside className="mesh side hidden w-1/2 flex-col justify-between gap-10 p-10 lg:flex xl:p-14">
        <Logo onColour className="h-12 self-start" />
        <div>
          <p className="max-w-lg text-balance font-display text-4xl leading-tight font-semibold tracking-[-0.03em] xl:text-5xl">Label production, from Master&nbsp;Card to shipping</p>
          <ul className="mt-8 flex flex-wrap gap-2">
            {AREAS_OF_WORK.map((a) => (
              <li key={a.label} className="side-chip px-3.5">
                <a.icon className="size-4" /> {a.label}
              </li>
            ))}
          </ul>
        </div>
        <span />
      </aside>
      <main className="shell-page grid min-w-0 flex-1 place-items-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="mb-10 lg:hidden"><Logo className="h-10" /></div>
          <h1 className="font-display text-3xl leading-tight font-semibold tracking-[-0.03em]">{title}</h1>
          <p className="mt-1.5 mb-8 text-sm text-muted">{description}</p>
          {children}
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { session, signIn } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  // The page that asked for the sign-in; without one (or from the start address) the Modules page.
  const asked = (location.state as { from?: string } | null)?.from;
  const from = !asked || asked === "/" ? MODULES_PATH : asked;

  if (session) return <Navigate to={session.user.mustChangePassword ? "/account/password" : from} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await signIn(username.trim(), password);
      navigate(s.user.mustChangePassword ? "/account/password" : from, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "UNKNOWN", "Sign-in failed."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Sign in" description="Use the username your administrator gave you.">
      <form onSubmit={submit} className="space-y-5" noValidate>
        {error && error.issues.length === 0 && (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            <CircleAlert className="mt-0.5 size-4 shrink-0" /> {error.message}
          </p>
        )}
        <Field label="Username" error={error?.field("username")}>
          {(p) => <Input {...p} className="h-11" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />}
        </Field>
        <Field label="Password" error={error?.field("password")}>
          {(p) => (
            <div className="relative">
              <Input {...p} className="h-11 pr-11" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} className="btn btn-ghost btn-circle btn-sm absolute top-1.5 right-1.5 z-10 text-muted">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          )}
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<LogIn className="size-4" />}>
          Sign in
        </Button>
        <p className="text-sm text-balance text-muted">Forgot your password? Ask a system administrator to reset it.</p>
      </form>
    </AuthLayout>
  );
}

export function ChangePasswordPage() {
  const { session, refresh } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const forced = !!session?.user.mustChangePassword;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next !== confirm) {
      setError(new ApiError(422, "VALIDATION_FAILED", "", [{ path: "confirm", message: "The two passwords don't match" }]));
      return;
    }
    setBusy(true);
    try {
      await api.post("/auth/change-password", { currentPassword: current, newPassword: next });
      await refresh();
      toast.success("Password changed. Your other sessions were signed out.");
      navigate(forced ? MODULES_PATH : "/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err : null);
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <form onSubmit={submit} className="max-w-md space-y-4" noValidate>
      {error && error.issues.length === 0 && error.message && (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error.message}
        </p>
      )}
      <Field label="Current password" required error={error?.field("currentPassword")}>
        {(p) => <Input {...p} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
      </Field>
      <Field label="New password" required hint="At least 10 characters, with letters and numbers." error={error?.field("newPassword")}>
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
      </Field>
      <Field label="Confirm new password" required error={error?.field("confirm")}>
        {(p) => <Input {...p} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
      </Field>
      <Button type="submit" variant="primary" loading={busy} icon={<KeyRound className="size-4" />}>
        Change password
      </Button>
    </form>
  );

  if (forced) {
    return (
      <AuthLayout title="Choose a new password" description="Your password was set by an administrator. Choose your own before continuing.">
        {form}
      </AuthLayout>
    );
  }
  return (
    <>
      <PageHeader title="Change password" crumbs={[{ label: "Account" }, { label: "Change password" }]} />
      <Card>{form}</Card>
    </>
  );
}
