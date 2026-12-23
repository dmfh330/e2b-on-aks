import { Suspense } from "react";
import { DatabaseView } from "@/components/database/database-view";

// The selected table lives in the query string (?table=schema.name); useSearchParams needs a Suspense boundary.
// The body renders on the client only, so there is nothing to validate for instant navigation.
export const instant = false;

export default function DatabasePage() {
  return (
    <Suspense fallback={null}>
      <DatabaseView />
    </Suspense>
  );
}
