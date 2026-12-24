import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, setCsrfToken, setUnauthenticatedHandler } from "@/lib/api";
import { AuthContext, type AuthValue, type SessionInfo } from "./auth-context";

export type { SessionInfo } from "./auth-context";

const ME_KEY = ["auth", "me"] as const;

/** Auth state lives only here (memory). Nothing about the session is persisted in the browser. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: async () => {
      try {
        return await api.get<SessionInfo>("/auth/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  const session = me.data ?? null;
  const [signedOut, setSignedOut] = useState(false);
  const lastUser = useRef<string | null>(null);
  useEffect(() => {
    if (session) lastUser.current = session.user.id;
  }, [session]);
  useEffect(() => setCsrfToken(session?.csrfToken ?? null), [session?.csrfToken]);
  useEffect(() => setUnauthenticatedHandler(() => qc.setQueryData(ME_KEY, null)), [qc]);

  const permissions = useMemo(() => new Set(session?.permissions ?? []), [session]);
  const can = useCallback((key: string) => permissions.has(key), [permissions]);
  const canAny = useCallback((...keys: string[]) => keys.some((k) => permissions.has(k)), [permissions]);

  // Drop every cached record from the previous user, but keep the session
  // query itself: clear() would detach its live observer and the UI would
  // never see the new session.
  const dropOtherQueries = useCallback(() => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] }), [qc]);

  const signIn = useCallback(
    async (username: string, password: string) => {
      // The browser may still hold a valid session this page doesn't know about
      // (signed in from another tab, or another port on this computer). The server
      // then wants that session's token, so pick it up before signing in.
      try {
        setCsrfToken((await api.get<SessionInfo>("/auth/me")).csrfToken);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) throw e;
        setCsrfToken(null);
      }
      const s = await api.post<SessionInfo>("/auth/login", { username, password });
      setCsrfToken(s.csrfToken);
      setSignedOut(false);
      // The same person back after the session ran out keeps the records on screen (and the
      // handheld form being filled in); they are loaded again. Anybody else starts clean.
      if (lastUser.current === s.user.id) void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== ME_KEY[0] });
      else dropOtherQueries();
      qc.setQueryData(ME_KEY, s);
      return s;
    },
    [qc, dropOtherQueries],
  );
  const signOut = useCallback(async () => {
    try {
      await api.post("/auth/logout");
    } finally {
      setCsrfToken(null);
      setSignedOut(true);
      lastUser.current = null;
      qc.setQueryData(ME_KEY, null);
      dropOtherQueries();
    }
  }, [qc, dropOtherQueries]);

  const value: AuthValue = {
    session,
    loading: me.isPending,
    can,
    canAny,
    signIn,
    signedOut,
    signOut,
    refresh: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
