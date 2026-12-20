import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, type ReactNode } from "react";
import { api, ApiError } from "../api/client";
import type { User } from "../api/types";

interface AuthState {
  user: User | null;
  loading: boolean;
  error: unknown;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthCtx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return (await api.get<{ user: User }>("/api/auth/me")).user;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: Infinity,
    retry: 1,
  });

  // Drop every cached query except the session itself (clearing "me" would detach its live observer).
  const resetCache = () => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "me" });

  const value: AuthState = {
    user: me.data ?? null,
    loading: me.isLoading,
    error: me.error,
    login: async (email, password) => {
      const { user } = await api.post<{ user: User }>("/api/auth/login", { email, password });
      resetCache();
      qc.setQueryData(["me"], user);
    },
    register: async (name, email, password) => {
      const { user } = await api.post<{ user: User }>("/api/auth/register", { name, email, password });
      resetCache();
      qc.setQueryData(["me"], user);
    },
    logout: async () => {
      await api.post("/api/auth/logout");
      resetCache();
      qc.setQueryData(["me"], null);
    },
  };
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
