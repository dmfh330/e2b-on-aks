"use client";

import useSWR, { type SWRConfiguration } from "swr";
import { clearToken, getToken } from "./token";

// The single entry point for browser calls to /api/*: adds Authorization: Bearer <token>;
// on 401 it clears the token and returns to the login page.
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit = {}, token = getToken()): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

  const res = await fetch(path, { ...init, headers, cache: "no-store" });
  if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/api/session")) {
    clearToken();
    window.location.replace("/login");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Data fetching with auto refresh (every 10 seconds by default). */
export function useApi<T>(path: string | null, opts: SWRConfiguration<T> = {}) {
  return useSWR<T>(path, (p: string) => api<T>(p), { refreshInterval: 10_000, ...opts });
}
