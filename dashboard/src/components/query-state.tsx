import { AlertCircle } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Handles the loading / error / empty states; renders children otherwise.
 * When a refresh fails but `data` from an earlier load exists, the content stays on screen below the error.
 */
export function QueryState({
  error,
  data,
  loading,
  empty,
  emptyText = "No data",
  children,
}: {
  error?: unknown;
  data?: unknown;
  loading?: boolean;
  empty?: boolean;
  emptyText?: string;
  children: React.ReactNode;
}) {
  const stale = data !== undefined;
  const banner = !!error && (
    <div role="alert" className="col-span-full flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      <AlertCircle className="size-4 shrink-0" />
      {stale && "Refresh failed, showing the last loaded data: "}
      {error instanceof Error ? error.message : String(error)}
    </div>
  );
  if (error && !stale) return banner;
  if (loading)
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  // The same fragment shape with and without the banner keeps children mounted across a failed refresh.
  return (
    <>
      {banner}
      {empty ? <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">{emptyText}</div> : children}
    </>
  );
}
