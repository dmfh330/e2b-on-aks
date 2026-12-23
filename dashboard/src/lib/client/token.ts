"use client";

// The dashboard token is kept in browser localStorage and only sent to this site's /api/*.
const KEY = "e2b-dashboard-token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string) {
  localStorage.setItem(KEY, token);
}

export function clearToken() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
