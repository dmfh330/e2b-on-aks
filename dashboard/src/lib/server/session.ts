import "server-only";
import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";
import type { NextRequest } from "next/server";
import { roles, type Role } from "@/lib/access";
import { extractBearer, isValidToken } from "./auth";

export const SESSION = "__Host-e2b-console";
export const FLOW = "__Host-e2b-flow";
export const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;
export type Principal = { role: Role; actor: string; mode: "token" | "entra" };

export function authMode() {
  const mode = process.env.DASHBOARD_AUTH_MODE ?? "token";
  if (mode !== "token" && mode !== "entra") throw new Error("Invalid Dashboard authentication mode");
  return mode;
}

export function entraConfig() {
  const tenant = process.env.DASHBOARD_ENTRA_TENANT_ID ?? "";
  const client = process.env.DASHBOARD_ENTRA_CLIENT_ID ?? "";
  const origin = process.env.DASHBOARD_ORIGIN ?? "";
  const secret = process.env.DASHBOARD_SESSION_KEY ?? "";
  const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  if (authMode() !== "entra" || !guid.test(tenant) || !guid.test(client) || secret.length < 40 ||
      !origin.startsWith("https://") || new URL(origin).origin !== origin) {
    throw new Error("Incomplete Entra configuration");
  }
  return { tenant, client, origin, issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
    key: createHash("sha256").update(secret).digest() };
}

// The ID token is verified by openid-client before this application-specific role mapping.
export function principalFromClaims(claims: JWTPayload): Principal | null {
  const { tenant, client, issuer } = entraConfig();
  if (claims.tid !== tenant || claims.iss !== issuer || claims.aud !== client || !claims.sub ||
      !claims.exp || claims.exp <= Date.now() / 1000 || !Array.isArray(claims.roles)) return null;
  const assigned = claims.roles;
  const role = [...roles].reverse().find((r) => assigned.includes(r));
  if (!role) return null;
  // A stable per-application pseudonym; no name, email or directory object ID in logs.
  const actor = createHash("sha256").update(`${issuer}:${claims.sub}`).digest("hex").slice(0, 24);
  return { role, actor, mode: "entra" };
}

type Purpose = typeof SESSION | typeof FLOW;

export async function seal(purpose: Purpose, claims: JWTPayload, lifetime: number) {
  const { key, issuer, client } = entraConfig();
  return new EncryptJWT(claims).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuer(issuer).setAudience(`${client}:${purpose}`).setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + lifetime).encrypt(key);
}

export async function unseal(purpose: Purpose, value: string | undefined) {
  if (!value) return null;
  const { key, issuer, client } = entraConfig();
  try {
    const { payload } = await jwtDecrypt(value, key, { issuer, audience: `${client}:${purpose}`,
      requiredClaims: ["iat", "exp"], keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] });
    return payload;
  } catch {
    return null;
  }
}

export async function principal(req: Request): Promise<Principal | null> {
  if (authMode() === "token") {
    return isValidToken(extractBearer(req.headers.get("authorization")))
      ? { role: "Administrator", actor: "shared-token", mode: "token" } : null;
  }
  const p = await unseal(SESSION, (req as NextRequest).cookies?.get(SESSION)?.value);
  if (!p || !roles.includes(p.role as Role) || typeof p.actor !== "string") return null;
  return { role: p.role as Role, actor: p.actor, mode: "entra" };
}
