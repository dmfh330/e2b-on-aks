import { createHash, timingSafeEqual } from "node:crypto";

// Shared token mode only. Entra uses a short-lived, server-issued cookie.

const digest = (s: string) => createHash("sha256").update(s).digest();

export function extractBearer(header: string | null): string | undefined {
  const m = header?.match(/^Bearer\s+(.+)$/i);
  return m?.[1].trim();
}

// Hash with SHA-256, then compare fixed-length digests so neither length nor byte position leaks via timing.
export function isValidToken(candidate: string | undefined): boolean {
  const expected = process.env.DASHBOARD_TOKEN?.trim();
  if (!expected || !candidate) return false;
  return timingSafeEqual(digest(candidate), digest(expected));
}
