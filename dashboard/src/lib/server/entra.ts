import "server-only";
import { ManagedIdentityCredential } from "@azure/identity";
import * as oidc from "openid-client";
import { entraConfig, FLOW, principalFromClaims, seal, SESSION, unseal } from "./session";

// The user-assigned Container Apps identity is a federated credential of the web application.
// No directory client secret or Entra tokens are sent to the browser.
const clientAuth: oidc.ClientAuth = async (_server, client, body) => {
  const clientId = process.env.AZURE_CLIENT_ID;
  if (!clientId) throw new Error("Dashboard identity is not configured");
  const credential = new ManagedIdentityCredential({ clientId });
  const assertion = await credential.getToken("api://AzureADTokenExchange/.default");
  if (!assertion?.token) throw new Error("Dashboard identity unavailable");
  body.set("client_id", client.client_id);
  body.set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
  body.set("client_assertion", assertion.token);
};

let discovery: Promise<oidc.Configuration> | undefined;
function provider() {
  const { client, issuer } = entraConfig();
  discovery ??= oidc.discovery(new URL(issuer), client, { id_token_signed_response_alg: "RS256" }, clientAuth,
    { execute: [oidc.enableNonRepudiationChecks], timeout: 10 }).catch((error) => {
    discovery = undefined;
    throw error;
  });
  return discovery;
}

export async function startLogin() {
  const { origin } = entraConfig();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const verifier = oidc.randomPKCECodeVerifier();
  const url = oidc.buildAuthorizationUrl(await provider(), {
    redirect_uri: `${origin}/auth/callback`, scope: "openid profile", response_type: "code",
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    prompt: "select_account", state, nonce,
  });
  return { url, cookie: await seal(FLOW, { state, nonce, verifier }, 600) };
}

export async function finishLogin(query: string, flow: string | undefined) {
  const { origin } = entraConfig();
  const pending = await unseal(FLOW, flow);
  if (!pending || typeof pending.state !== "string" || typeof pending.nonce !== "string" ||
      typeof pending.verifier !== "string") throw new Error("Sign-in expired");
  const callback = new URL("/auth/callback", origin);
  callback.search = query;
  const tokens = await oidc.authorizationCodeGrant(await provider(), callback, {
    expectedNonce: pending.nonce, expectedState: pending.state, pkceCodeVerifier: pending.verifier, idTokenExpected: true,
  });
  const claims = tokens.claims();
  const user = claims && principalFromClaims(claims);
  if (!user || !claims) throw new Error("Missing Dashboard application role");
  const maxAge = Math.min(1800, claims.exp - Math.floor(Date.now() / 1000));
  return { user, maxAge, cookie: await seal(SESSION, { actor: user.actor, role: user.role }, maxAge) };
}
