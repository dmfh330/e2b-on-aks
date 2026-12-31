"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AppLogo } from "@/components/app-logo";
import { api, ApiError, useApi } from "@/lib/client/api";
import { setToken } from "@/lib/client/token";

export default function LoginPage() {
  return <Suspense fallback={null}><LoginForm /></Suspense>;
}

function LoginForm() {
  const failed = useSearchParams().has("failed");
  const { data: auth, error: modeError } = useApi<{ mode: "token" | "entra" }>("/api/auth-mode", { refreshInterval: 0 });
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const token = value.trim();
    if (!token) return;
    // Browsers reject non ISO-8859-1 header values (e.g. a pasted full-width colon or CJK text),
    // and DASHBOARD_TOKEN is always visible ASCII, so catch this before calling fetch.
    if (!/^[!-~]+$/.test(token)) {
      setError("Token contains invalid characters. Paste only the token itself (printable ASCII, no spaces or other text).");
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      // Check the token against /api/session first; only save it if accepted.
      await api("/api/session", {}, token);
      setToken(token);
      window.location.replace("/");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Invalid token" : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <AppLogo className="mb-2 size-9" />
          <CardTitle>E2B on AKS Console</CardTitle>
          {auth?.mode === "token" && <CardDescription>
            Enter the Dashboard token. In a private terminal, run{" "}
            <code className="break-words text-xs">terraform -chdir=terraform/dashboard output -raw dashboard_token</code>.
          </CardDescription>}
        </CardHeader>
        <CardContent>
          {!auth && <p role="status">{modeError ? "Unable to load sign-in options." : "Loading sign-in options…"}</p>}
          {auth?.mode === "entra" && <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">Use the work account assigned to this deployment.</p>
            {failed && <p role="alert" className="text-sm text-destructive">Sign-in failed. Check your app role or try again.</p>}
            <Button render={<a href="/auth/sign-in" />} nativeButton={false}>Sign in with Microsoft</Button>
          </div>}
          {auth?.mode === "token" && <form onSubmit={submit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="token">Token</Label>
              <Input
                id="token"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-invalid={!!error}
              />
              {error && <p className="text-sm text-destructive">{error}</p>}
            </div>
            <Button type="submit" disabled={pending || !value.trim()}>
              {pending ? "Verifying…" : "Sign in"}
            </Button>
          </form>}
        </CardContent>
      </Card>
    </main>
  );
}
