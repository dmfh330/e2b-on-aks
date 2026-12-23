"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Info, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { earlyMiningCheck, miningScoreConfig } from "@/lib/abuse-rules";
import { bytes, lastPeriod as last, num } from "@/lib/format";

/** Exact binary size for rule text: 32 MiB rather than 32.0 MiB. */
const size = (n: number) => bytes(n).replace(/\.0 /, " ");

export function SandboxMiningInfo() {
  const {
    windowSeconds, sampleSeconds, minSamples, minSpanSeconds, freshnessSeconds, minCpuPercent, minHighCpuSamplePercent,
    maxMemoryVariationBytes, maxMemoryVariationShare, maxDiskVariationBytes, maxDiskBytesPerSecond, maxDiskOpsPerSecond,
  } = earlyMiningCheck;
  const score = miningScoreConfig;

  return (
    <Dialog.Root>
      <Dialog.Trigger
        render={<Button variant="ghost" size="icon-xs" className="text-muted-foreground" />}
        aria-label="About mining detection"
      >
        <Info aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/10">
          <div className="shrink-0 space-y-1 border-b p-4 sm:px-6">
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="text-base font-medium">How mining detection works</Dialog.Title>
              <Dialog.Close render={<Button variant="ghost" size="icon-sm" />} aria-label="Close">
                <X aria-hidden="true" />
              </Dialog.Close>
            </div>
            <Dialog.Description className="text-sm text-muted-foreground">
              Running sandboxes get a short-window check first. A separate score needs more telemetry.
            </Dialog.Description>
          </div>

          <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-6" role="region" aria-label="Detection criteria" tabIndex={0}>
            <section className="space-y-2">
              <h3 className="font-medium">Early signal: {windowSeconds}-second window</h3>
              <p className="text-muted-foreground">
                The check groups the last {windowSeconds} seconds into {sampleSeconds}-second samples. Collecting telemetry means
                there are too few usable samples or the latest samples are too old. Delays or gaps can make the wait longer.
              </p>
              <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
                <li>
                  <strong className="font-medium text-foreground">CPU:</strong> At least {minSamples} samples spanning
                  at least {minSpanSeconds} seconds, with the latest at most {freshnessSeconds} seconds old. If average CPU
                  is below {minCpuPercent}%, or fewer than {minHighCpuSamplePercent}% of samples reach {minCpuPercent}% CPU,
                  the check reports No signal detected without waiting for disk or memory.
                </li>
                <li>
                  <strong className="font-medium text-foreground">Memory and disk usage:</strong> With sustained high CPU,
                  the check needs at least {minSamples} samples each of used memory and used disk space, plus known total memory.
                  Used memory may vary by at most {size(maxMemoryVariationBytes)} or {num(maxMemoryVariationShare * 100)}% of
                  total memory, whichever is greater. Used disk space may vary by at most {size(maxDiskVariationBytes)}.
                </li>
                <li>
                  <strong className="font-medium text-foreground">Disk I/O:</strong> The check needs at least {minSamples} complete
                  samples spanning at least {minSpanSeconds} seconds, with the latest at most {freshnessSeconds} seconds old.
                  Each sample needs bytes and operation counts in both directions. Combined reads and writes must average at most
                  {size(maxDiskBytesPerSecond)}/s and {num(maxDiskOpsPerSecond)} operations/s.
                </li>
              </ul>
              <p className="text-muted-foreground">All three sets of criteria must pass to show Suspected mining.</p>
            </section>

            <section className="space-y-2">
              <h3 className="font-medium">Mining score: at least {score.minSamples} valid minutes</h3>
              <p className="text-muted-foreground">
                A score requires {score.minSamples} valid CPU minutes in the {last(score.windowMinutes)}, including one in
                the last {score.latestMinutes} minutes. Each valid CPU minute needs at least {score.minCpuSamplesPerMinute}{" "}
                {score.sampleSeconds}-second samples. Waiting {score.minSamples} minutes alone does not guarantee a score.
              </p>
              <p className="text-muted-foreground">
                A nonzero score requires median CPU of at least {score.busyGate}% and at least {score.stillBusyMinutes} minutes
                at or above {score.busyGate}% in the latest {score.stillBusyWindowMinutes} minutes. Points reflect CPU usage
                and stability, low disk activity, small but frequent network transfers, and busy minutes over the{" "}
                {last(score.persistenceMinutes)}. Disk and network minutes each need at least {score.minCoverageSeconds}{" "}
                seconds of coverage in both directions.
              </p>
              <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
                <li><strong className="font-medium text-foreground">Low:</strong> Below {score.watch} out of 100.</li>
                <li>
                  <strong className="font-medium text-foreground">Watch:</strong> At least {score.watch}, until the Review
                  criteria are met.
                </li>
                <li>
                  <strong className="font-medium text-foreground">Review:</strong> At least {score.review}, with{" "}
                  {score.minSamples} valid disk minutes aligned with valid CPU minutes and at least {score.persistLow} busy
                  minutes in the {last(score.persistenceMinutes)}. Network evidence must cover at least{" "}
                  {score.minNetworkMinutes} minutes and at least {num(score.minNetworkCoverage * 100)}% of valid CPU minutes in
                  the {last(score.windowMinutes)}. More than {num(score.networkActiveLow * 100)}% of those network
                  minutes must exceed {size(score.networkFloor)} of combined traffic, and the 90th percentile must be below{" "}
                  {num(score.networkZero / 1024)} KiB/min.
                </li>
              </ul>
            </section>

            <p className="border-t pt-4 text-muted-foreground">
              Telemetry unavailable means detection could not read its data source. Resource patterns can also occur in
              legitimate workloads. Review indicates that a person should investigate; detection takes no automatic action.
            </p>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
