import Image from "next/image";
import { cn } from "@/lib/utils";

/** The project's own mark (same artwork as src/app/icon.svg). */
export function AppLogo({ className }: { className?: string }) {
  return <Image src="/logo.svg" alt="E2B on AKS" width={18} height={18} unoptimized className={cn("shrink-0", className)} />;
}
