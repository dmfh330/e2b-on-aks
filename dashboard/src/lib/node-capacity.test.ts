import { expect, test } from "bun:test";
import { capacity, managedStandby, readyCapacity } from "./node-capacity";

const mib = 1024 ** 2;
const metrics = { hugePageSizeBytes: 2 * mib, hugePagesTotal: 3072, hugePagesUsed: 2048,
  hugePagesReserved: 512, allocatedMemoryBytes: 4096 * mib };

test("capacity takes the larger of allocations and claimed pages", () => {
  expect(capacity(metrics)?.available).toBe(1024 * mib);
  expect(capacity({ ...metrics, allocatedMemoryBytes: 5632 * mib })?.available).toBe(512 * mib);
  expect(capacity({ ...metrics, hugePagesUsed: 3072 })?.available).toBe(0);
});

test("headroom excludes standby nodes and distinguishes contiguous placement from aggregate memory", () => {
  expect(readyCapacity([{ status: "ready", metrics }, { status: "ready", metrics }, { status: "standby", metrics }]))
    .toEqual({ count: 2, available: 2048 * mib, largest: 1024 * mib });
});

test("missing data is distinct from zero free capacity", () => {
  expect(readyCapacity([{ status: "ready", metrics: { ...metrics, hugePagesTotal: 0 } }]).available).toBeNull();
  expect(readyCapacity([])).toEqual({ count: 0, available: 0, largest: 0 });
});

test("only a standby with a recorded owner is managed", () => {
  expect(managedStandby({ status: "standby", statusOwner: "orch-autoscaler" })).toBe(true);
  expect(managedStandby({ status: "standby", statusOwner: "maintenance" })).toBe(true);
  expect(managedStandby({ status: "standby" })).toBe(false);
  expect(managedStandby({ status: "ready" })).toBe(false);
});
