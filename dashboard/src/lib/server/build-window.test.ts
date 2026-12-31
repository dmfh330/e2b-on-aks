import { expect, test } from "bun:test";
import { estimateBuildCompute } from "@/lib/build-window";
import { buildStatus, windowRequest } from "./build-window";

const report = { observedAt: 1000, nodeSeconds: 3600, coveredSeconds: 3600, activeBuilds: 0,
  cliUntil: 0, region: "eastus2", sku: "Standard_D4ds_v6", nodes: 1, month: "2026-12", power: "Running", action: "keep" };
const map = { metadata: { resourceVersion: "1" }, data: { report: JSON.stringify(report) } };
const status = buildStatus(map, map, 1000);

test("a bounded request updates only the versioned lease", () => {
  expect(windowRequest({ version: "1", minutes: 15 }, status, 1000)).toEqual({
    metadata: { resourceVersion: "1" }, data: { issuedAt: "1000", until: "1900" },
  });
  expect(() => windowRequest({ version: "0", minutes: 15 }, status, 1000)).toThrow("changed");
  expect(() => windowRequest({ version: "1", minutes: 15 }, { ...status, until: 4000 }, 1000)).toThrow("longer");
  for (const minutes of [-1, 1, 241, "60", null, 15.5]) {
    expect(() => windowRequest({ version: "1", minutes }, status, 1000)).toThrow("available");
  }
});

test("stale observations prevent starts, but allow release", () => {
  const stale = buildStatus(map, map, 2500);
  expect(stale.stale).toBe(true);
  expect(() => windowRequest({ version: "1", minutes: 60 }, stale, 2500)).toThrow("fresh");
  expect(windowRequest({ version: "1", minutes: 0 }, stale, 2500).data.until).toBe("0");
});

test("the price estimate is limited to known region and VM combinations", () => {
  expect(estimateBuildCompute(report)).toBeCloseTo(0.249);
  expect(estimateBuildCompute({ ...report, region: "other" })).toBeNull();
  expect(estimateBuildCompute({ ...report, sku: "other" })).toBeNull();
});
