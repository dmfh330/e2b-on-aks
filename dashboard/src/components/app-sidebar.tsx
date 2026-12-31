"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Activity, Box, Boxes, ChevronRight, Cloud, Code, Database, Eye, LayoutDashboard, LogOut, Server, Table2 } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { AppLogo } from "@/components/app-logo";
import { api, useApi } from "@/lib/client/api";
import { useAccess } from "@/components/auth-gate";
import { toast } from "sonner";
import { clearToken } from "@/lib/client/token";
import { tableHref } from "@/lib/db";
import type { DbOverview, DbTableSummary } from "@/lib/types";

// Add an entry here when adding a page.
const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/quickstart", label: "Quickstart", icon: Code },
  { href: "/sandboxes", label: "Sandboxes", icon: Box },
  { href: "/observability", label: "Observability", icon: Activity },
  { href: "/nodes", label: "Nodes", icon: Server },
  { href: "/templates", label: "Templates", icon: Boxes },
  { href: "/azure", label: "Azure Resources", icon: Cloud },
] as const;

export function AppSidebar() {
  const pathname = usePathname();
  const { role, mode } = useAccess();

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href="/" />}>
              <div className="flex aspect-square size-8 items-center justify-center">
                <AppLogo className="size-7" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">E2B on AKS</span>
                <span className="truncate text-xs text-muted-foreground">Console</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Manage</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map(({ href, label, icon: Icon }) => (
                <SidebarMenuItem key={href}>
                  <SidebarMenuButton
                    tooltip={label}
                    isActive={href === "/" ? pathname === "/" : pathname.startsWith(href)}
                    render={<Link href={href} />}
                  >
                    <Icon />
                    <span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {/* useSearchParams (current table) needs a Suspense boundary under cacheComponents. */}
        <Suspense fallback={null}>
          {role === "Administrator" && <DatabaseNav />}
        </Suspense>
      </SidebarContent>
      <SidebarFooter>
        {mode === "entra" && <span className="px-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">Microsoft Entra · {role}</span>}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Sign out"
              onClick={async () => {
                if (mode === "entra") {
                  try { await api("/api/session", { method: "DELETE" }); }
                  catch { toast.error("Sign out failed. Reload the page to check your session."); return; }
                }
                clearToken();
                window.location.replace("/login");
              }}
            >
              <LogOut />
              <span>Sign out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

// "Database" group: one collapsible entry per schema, listing every table / view found in the E2B PostgreSQL database.
function DatabaseNav() {
  const pathname = usePathname();
  const current = useSearchParams().get("table");
  const { data } = useApi<DbOverview>("/api/db?counts=false", { refreshInterval: 60_000 });
  const tables = data?.enabled ? data.tables : [];
  const schemas = Map.groupBy(tables, (t) => t.schema);
  const onDatabase = pathname.startsWith("/database");

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Database</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="All tables" isActive={onDatabase && !current} render={<Link href="/database" />}>
              <Database />
              <span>All tables</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {[...schemas].map(([schema, list]) => (
            <SchemaNav
              key={schema}
              schema={schema}
              tables={list}
              current={onDatabase ? current : null}
            />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

function SchemaNav({ schema, tables, current }: { schema: string; tables: DbTableSummary[]; current: string | null }) {
  const containsCurrent = tables.some((t) => `${t.schema}.${t.name}` === current);
  return (
    <Collapsible defaultOpen={schema === "public" || containsCurrent} render={<SidebarMenuItem />}>
      <CollapsibleTrigger
        render={<SidebarMenuButton tooltip={`Schema ${schema}`} className="group/schema" />}
      >
        <ChevronRight className="transition-transform group-data-[panel-open]/schema:rotate-90" />
        <span>{schema}</span>
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">{tables.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SidebarMenuSub>
          {tables.map((t) => {
            const Icon = t.kind.includes("view") ? Eye : Table2;
            return (
              <SidebarMenuSubItem key={t.name}>
                <SidebarMenuSubButton
                  size="sm"
                  isActive={`${t.schema}.${t.name}` === current}
                  render={<Link href={tableHref(t.schema, t.name)} title={`${t.schema}.${t.name}`} />}
                >
                  <Icon className="text-muted-foreground!" />
                  <span>{t.name}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}
