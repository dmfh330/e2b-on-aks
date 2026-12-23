import { Suspense } from "react";
import { ObservabilityView } from "@/components/observability/observability-view";

// useSearchParams needs a Suspense boundary; the body renders on the client only, so there is nothing to
// validate for instant navigation.
export const instant = false;

export default function ObservabilityPage() {
  return (
    <Suspense fallback={null}>
      <ObservabilityView />
    </Suspense>
  );
}
