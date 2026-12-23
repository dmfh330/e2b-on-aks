"use client";

import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

export type ConfirmSpec = {
  title: string;
  description: React.ReactNode;
  confirmText: string;
  success: string;
  destructive?: boolean;
  action: () => Promise<unknown>;
};

/** Confirmation for destructive actions. Closed when spec is null; on confirm, runs action and shows a toast. */
export function ConfirmDialog({ spec, onClose }: { spec: ConfirmSpec | null; onClose: () => void }) {
  const [pending, setPending] = useState(false);

  async function run() {
    if (!spec) return;
    setPending(true);
    try {
      await spec.action();
      toast.success(spec.success);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog open={!!spec} onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{spec?.title}</AlertDialogTitle>
          <AlertDialogDescription>{spec?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant={spec?.destructive ? "destructive" : "default"} disabled={pending} onClick={run}>
            {pending ? "Working…" : spec?.confirmText}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
