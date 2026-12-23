"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AppLogo } from "@/components/app-logo";
import { api, ApiError } from "@/lib/client/api";
import { setToken } from "@/lib/client/token";

export default function LoginPage() {
  const router = useRouter();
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
      router.replace("/");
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
          <CardDescription>
            Enter the dashboard token. Get it with <code className="text-xs">scripts/deploy.sh output</code>.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-4">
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
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
