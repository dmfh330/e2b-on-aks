"use client";

import { createContext, useContext, useEffect } from "react";
import type { Access } from "@/lib/access";
import { useApi } from "@/lib/client/api";
import { clearToken } from "@/lib/client/token";
import { QueryState } from "@/components/query-state";

const Session = createContext<Access | null>(null);

export function useAccess() {
  const value = useContext(Session);
  if (!value) throw new Error("Missing Dashboard session");
  return value;
}

// The server also checks every request. The UI only uses this snapshot to decide which actions to show.
export function AuthGate({ children }: { children: React.ReactNode }) {
  const { data, error, isLoading } = useApi<Access>("/api/session?details=1", { refreshInterval: 60_000 });
  useEffect(() => {
    if (data?.mode === "entra") clearToken();
  }, [data?.mode]);
  if (!data) return <QueryState loading={isLoading} error={error}>{null}</QueryState>;
  return <Session.Provider value={data}>{children}</Session.Provider>;
}
