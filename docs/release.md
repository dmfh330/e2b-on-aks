# Release readiness

**English** | [简体中文](zh/release.md)

This is a community reference deployment. The default profile prioritizes a small four-node footprint and has single points of failure. Evaluate the [production settings](deployment.md) and rehearse recovery before handling production workloads.

## Compatibility and evidence

Checked 2026-12-25. A version in the repository identifies a deployment target. The last column describes the tests already recorded in [eastus2](reports/multinode-eastus2.md).

| Component | Current target | Recorded verification |
|---|---|---|
| AKS / host | 1.37, Ubuntu 24.04, Linux amd64 | 1.34.12 on an existing cluster. New 1.37 installation pending. |
| Sandbox / build VM | 2–3 × D4s_v6 / D4ds_v6 | D4s_v6 sandbox placement, D4ds_v6 builds and cross-size recovery |
| E2B Embed / envd | v0.32.0 / v0.10.0 | v0.32.0; eight sandboxes split 4+4 with forced cross-node resume on December 23 |
| Local Helm chart | 0.4.0 | Previous live revision used 0.3.1. Recovery logic, optional [features](advanced.md) and zone selection have local tests only. |
| Python SDK | 2.68.1 | 2.68.0 in the December 18 report |
| JavaScript SDK / CLI | 2.68.0 / 2.26.2 | 2.67.1 / 2.26.1 on December 13 |
| Ingress | Envoy Gateway 1.10.1; optional cert-manager v1.22.0 | HTTP ingress. Live wildcard certificate issuance on this combination is pending. |

Changing `KUBERNETES_VERSION` on an existing cluster does not upgrade it. Follow the [AKS upgrade procedure](operations.md#aks-and-node-images). Check the [AKS support calendar](https://learn.microsoft.com/azure/aks/supported-kubernetes-versions) and regional availability before provisioning.

## Acceptance for a new release

Run the cloud steps only in an authorized, isolated environment with a fresh database, a delegated test domain and an approved budget. Record the commit, versions, region, duration, failure cases and cleanup in a [redacted report](reports/README.md). Check the boxes only after the corresponding run.

- [ ] From a clean checkout, run `REQUIRE_BUILD_TOOLS=1 scripts/check.sh` and build the documentation with the locked dependencies. Review the public file list and redistribution permissions.
- [ ] Follow [Quickstart](quickstart.md) from an empty resource group. Verify bootstrap, all three pools, initial migrations, `base`, `check-egress`, certificate readiness and an HTTPS request to the API.
- [ ] Run the Python example and the Dashboard **Quickstart** JavaScript and CLI examples. Verify command execution and file access; clean up the test sandboxes.
- [ ] Follow [multi-node verification](verification.md). Run `uv run scripts/verify-multinode.py --count 8 --force-cross-node` in a maintenance window and verify the marker on a different node.
- [ ] With an idle baseline of two nodes, run the [scale-out exercise](verification.md#optional-migration-and-scaling-verification). Verify the third node receives work. Wait for natural scale-in and confirm both remaining nodes are ready and protected.
- [ ] Exercise [build pool stop and start](operations.md#pause-the-build-pool-when-only-running-existing-templates). Verify existing templates while stopped and run `uv run scripts/verify-build-window.py --copy` after recovery.
- [ ] Re-run `infra-plan` and the deployment, check for unexpected replacements, then rotate the Dashboard token and verify the new revision and access. Rehearse the [recovery procedure](backup.md).
- [ ] In isolated opt-in deployments, sign in as each assigned Entra role, test one time-limited build and release, verify both leases and automatic stop, confirm incident and recovery delivery, and record actual zone placement.
- [ ] In the disposable environment, follow [teardown](operations.md#destroy). Confirm that only intentionally retained resources remain and review ongoing charges. Keep the database owner's cleanup separate.

Publish a version tag and GitHub Release only after reviewing the results. Include a link to the report, the exact supported combination, upgrade and rollback notes, and the known limitations. The project release, chart and upstream Embed have independent versions.

## Candidate artifacts

Run **Actions → Release candidate → Run workflow** on the reviewed commit. The read-only workflow runs the test suite, validates the default and extended manifests against the Kubernetes, Envoy Gateway and cert-manager schemas, builds the site and uploads a source archive, Helm package and `SHA256SUMS` for 14 days. It cannot deploy Azure resources or publish a release. To build from a clean checkout locally, run `python3 scripts/package-release.py --output dist`. For a private preview of edits, use `--preview` with an empty output directory and check every included file. After downloading, run `sha256sum -c SHA256SUMS` inside the artifact directory.

## Roadmap

1. Exercise OS maintenance, failed-node replacement, database recovery and zone failures under a representative workload. Measure creation and resume latency distributions and failure rates.
2. Verify Entra federation and account lifecycle with directory administrators. Review audit retention and the build namespace permissions.
3. Calibrate operational thresholds against measured workloads. Compare sampled build costs to billed node-hours and validate alert delivery during maintenance.
