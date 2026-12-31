# Field test reports

**English** | [简体中文](../zh/reports/README.md)

Different VM sizes may lead to different conclusions, so each report is a separate document to make comparison easy.

The [release checklist](../release.md) identifies what still needs verification on the current defaults. Keep previous results tied to their recorded versions. Local tests and simulated Dashboard data do not count as Azure acceptance.

| Report | Contents |
|---|---|
| [multinode-eastus2.md](multinode-eastus2.md) | Multi-node deployment, recovery and scaling verification, with a VM size comparison table |
| [pmu-guide.md](pmu-guide.md) | What PMU metrics are for and how to check a node (read before testing; no measured results yet) |

## Adding a report

Use the [aggregate JSON output](../verification.md#read-only-checks-and-benchmark-reports) to prepare a table with sample counts, failures and latency percentiles. Keep the raw local file outside the repository. Record manual recovery steps and verify both the restored data and the final node count.

- File name: `<topic>-<VM size or region>.md`, for example `pmu-d4s-v6.md`. Register it in the table above after adding it.
- Write each report in English under `docs/reports/`, with a Chinese version of the same filename under `docs/zh/reports/`.
- Must state: test date, region, VM size, CPU model, kernel version, node image version, E2B version, reproduction commands, results and unverified items.
- Redaction: remove personal information and account identifiers (names, email addresses, user names, subscription and tenant IDs, public IPs, resource account names, keys, connection strings). Keep VM sizes, versions and measurement data as they are.
