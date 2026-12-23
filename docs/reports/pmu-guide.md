# Why PMU matters for E2B sandboxes

**English** | [简体中文](../zh/reports/pmu-guide.md)

The PMU (Performance Monitoring Unit) is a set of hardware counters built into the CPU that can count events such as cycles, instructions, cache misses, branch mispredictions and floating-point instructions.

E2B sandboxes run arbitrary user-submitted code. Existing metrics show **how much CPU** a sandbox uses; the PMU can further show **what kind of work the CPU is doing and how efficiently**. The most direct use is telling mining apart from normal full-load computation; it can also be used for performance analysis and capacity planning.

**Current status**: the default sandbox VM size of this project, `Standard_D4s_v6`, has not been tested yet.

## Why CPU utilization is not enough

Compilation, video transcoding, scientific computing and mining can all drive the CPU to 100%, and are hard to tell apart on a utilization curve. PMU metrics can reveal their differences:

| Metric to collect | How it is calculated | Question it answers |
|---|---|---|
| IPC | Instructions / cycles | Is the CPU executing efficiently, or mostly waiting for memory and other resources? |
| L1D and LLC miss rates | Misses per thousand instructions | Is the workload bound by cache or memory access? Could sandboxes on the same node be contending for the last-level cache? |
| dTLB miss rate | Misses per thousand instructions | Is address translation overhead too high? Might hugepages help? |
| Branch misprediction rate | Mispredictions per thousand instructions | Is performance affected by branch prediction? |
| Floating-point instruction mix | Number of floating-point instructions of each width per thousand instructions | What kind of computation is the workload doing? Does it match known mining signatures? |

No single metric is enough to draw a conclusion; they need to be read together and compared with a baseline of similar workloads.

## Value for E2B

### 1. Identifying mining with fewer false positives

This is the primary reason to collect PMU metrics. The project's existing [mining detection](../abuse-monitoring.md) judges by CPU, memory, disk and network usage; legitimate CPU-intensive jobs may be flagged, and low-usage or intermittent mining may be missed.

The PMU reflects instruction mix and memory access characteristics, which are determined by the algorithm itself and are much harder to disguise than utilization. For example, Monero's RandomX algorithm has recognizable characteristics in its floating-point instruction mix and cache access. PMU fingerprints should be used together with existing signals; each mining algorithm needs its own calibrated thresholds, and the false positive rate on normal workloads also needs to be measured.

### 2. Explaining why a sandbox is slow

Two sandboxes both at 100% CPU may get very different amounts of work done. IPC and miss rates help determine whether the bottleneck is computation, memory or branch prediction, and also provide clues for investigating interference between sandboxes on the same node.

### 3. Choosing VM sizes and deployment density

Comparing IPC and miss rates for the same workload across VM sizes or sandbox densities shows whether efficiency drops as density increases, informing node selection and cost optimization.

## At which layer to collect

```text
Azure physical machine (Hyper-V, L0)    The physical PMU is here
└── AKS sandbox node (Azure VM, L1)     Collect here; requires Azure to expose a vPMU to the VM
    └── Firecracker sandbox (L2)        No PMU needed
```

Collect on the **sandbox node (L1)**, not inside sandboxes:

- **Attributable to sandboxes**: each Firecracker vCPU is a thread on the node (`fc_vcpu*`); counting per thread with `perf_event_open` attributes readings to a specific sandbox.
- **Outside user control**: with in-sandbox collection, users could stop or tamper with the collector.
- **Sandboxes have no PMU anyway**: Firecracker hides the PMU from the guest. This does not affect counting on the node and avoids exposing hardware counters to untrusted code.

Collect in **counting mode** with `exclude_host=1`, counting only the sandbox's own execution. This yields only aggregate numbers and reads neither user code nor data.

## Key prerequisite on Azure

AKS nodes are Azure VMs, so whether the PMU can be used depends on whether Azure exposes a vPMU to that VM size. **If it is not exposed, installing `perf` on the node, tuning kernel parameters or changing E2B configuration cannot make up for the missing hardware counters.**

Seeing only cycles and instructions is not enough either: mining fingerprints also need events such as floating-point instruction mix and L1D and dTLB misses, and `exclude_host` must work correctly under nested virtualization.

First run a quick check as root on a sandbox node:

```bash
# Should include cpu; if not, the kernel cannot see the x86 core PMU
ls /sys/bus/event_source/devices/

# Should be Y
cat /sys/module/kvm/parameters/enable_pmu

# Should show non-zero readings, not <not supported>
perf stat -e cycles,instructions -- sleep 1
```

Passing all three only shows that the basic conditions are met. You still need to verify that counting guest mode only on `fc_vcpu*` threads (`perf stat -e cycles:G -t <tid>`) returns values, that idle sandboxes read close to 0, that the required cache and floating-point events are available, and that there are enough counters.

When the PMU is unavailable, sandboxes still run normally and existing mining detection is unaffected; only the instruction-level evidence is missing.

## Next steps

1. Complete the checks above on a `Standard_D4s_v6` sandbox node and record the results according to the [report requirements](README.md#adding-a-report).
2. If the PMU is not visible inside the VM, use the test results to request vPMU capability from Azure, or evaluate other VM sizes.
3. If it is available, first measure collection overhead and false positive rate before deciding whether to integrate it with existing monitoring. This project currently has no PMU collection component; if added, it should be implemented as a separate node component without modifying E2B code.
