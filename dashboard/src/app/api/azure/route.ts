import { azureSummary } from "@/lib/server/azure";
import { handle } from "@/lib/server/http";

export const GET = handle(() => azureSummary());
