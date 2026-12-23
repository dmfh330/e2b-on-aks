"use client";

import { useMemo, useState } from "react";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CodeBlock } from "@/components/code-block";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import { useApi } from "@/lib/client/api";
import { buildExamples, envExports } from "@/lib/examples";
import type { ConnectionInfo, Template } from "@/lib/types";

const DEFAULT_TEMPLATE = "base";

// Name usable as templateID in API / CLI / SDK calls: alias first, then the team-scoped name, then the ID.
const templateRef = (t: Template) => t.aliases?.[0] ?? t.names?.[0] ?? t.templateID;

export default function QuickstartPage() {
  const conn = useApi<ConnectionInfo>("/api/connection", { refreshInterval: 0 });
  const templates = useApi<Template[]>("/api/templates", { refreshInterval: 0 });
  const [picked, setPicked] = useState<string | null>(null);

  const options = useMemo(
    () => [...new Set((templates.data ?? []).filter((t) => t.buildStatus === "ready").map(templateRef))],
    [templates.data],
  );
  const template =
    picked ?? (options.includes(DEFAULT_TEMPLATE) ? DEFAULT_TEMPLATE : (options[0] ?? DEFAULT_TEMPLATE));
  const tabs = useMemo(() => (conn.data ? buildExamples(conn.data, template) : []), [conn.data, template]);

  return (
    <>
      <PageHeader
        title="Quickstart"
        description="Create, list and manage sandboxes on this deployment with curl, the E2B CLI or the E2B SDKs"
      />
      <QueryState error={conn.error} data={conn.data} loading={conn.isLoading}>
        {conn.data && (
          <>
            <Card>
              <CardHeader>
                <CardTitle>1. Configure your environment</CardTitle>
                <CardDescription>
                  Every example below reads these variables. Replace the API key placeholder with the team API key
                  from <code className="text-xs">terraform -chdir=terraform/platform output -raw team_api_key</code>;
                  the console never sends it to the browser.
                </CardDescription>
                <CardAction>
                  <div className="flex items-center gap-2">
                    <Label htmlFor="template" className="text-xs text-muted-foreground">
                      Template
                    </Label>
                    <Select value={template} onValueChange={(v) => setPicked(v as string)}>
                      <SelectTrigger id="template" size="sm" className="min-w-32" aria-label="Template">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(options.length ? options : [template]).map((t) => (
                          <SelectItem key={t} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </CardAction>
              </CardHeader>
              <CardContent className="space-y-3">
                <CodeBlock code={envExports(conn.data)} lang="bash" />
                {conn.data.sandboxUrl && (
                  <p className="text-xs text-muted-foreground">
                    This deployment has no custom domain and serves plain HTTP, so the SDK and CLI also need{" "}
                    <code>E2B_SANDBOX_URL</code> to reach sandboxes through the ingress IP.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>2. Call the API</CardTitle>
                <CardDescription>
                  Steps in each tab run in order and share the sandbox created in the first step.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Tabs defaultValue="curl">
                  <TabsList>
                    {tabs.map((t) => (
                      <TabsTrigger key={t.id} value={t.id}>
                        {t.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  {tabs.map((t) => (
                    <TabsContent key={t.id} value={t.id} className="space-y-6 pt-2">
                      <p className="text-muted-foreground">{t.intro}</p>
                      {t.examples.map((e) => (
                        <section key={e.title} className="space-y-2">
                          <h3 className="font-medium">{e.title}</h3>
                          {e.description && <p className="text-xs text-muted-foreground">{e.description}</p>}
                          <CodeBlock code={e.code} lang={e.lang ?? t.lang} />
                        </section>
                      ))}
                    </TabsContent>
                  ))}
                </Tabs>
              </CardContent>
            </Card>
          </>
        )}
      </QueryState>
    </>
  );
}
