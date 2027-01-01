# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

## Unreleased

Release candidate changes for the community reference deployment. [Acceptance status](docs/release.md).

- Keep the published E2B Embed v0.32.0 runtime and envd v0.10.0. Update the local Helm chart to 0.4.0 and the Python SDK in verification scripts to 2.68.1.
- Add optional [Entra sign-in, bounded build windows, operational alerts and new-cluster zone selection](docs/advanced.md). All four are disabled by default and require field verification.
- Add read-only maintenance checks, redacted performance summaries and a manual candidate workflow that verifies and packages a commit without publishing it.
- Reapply node protection before returning a host to service. Retry interrupted transitions and check the standby owner and all work counters before handover.
- Preserve deployment failure codes. Check incremental vCPU requirements, honor custom Service CIDRs and stop teardown on failed state reads or failed stages.
- Query regions through Azure Resource Manager in the preflight check. Azure CLI 2.94.1 rejects `az account list-locations --subscription`, which made every region look unavailable. Failed region, resource provider and resource group queries now stop the check and show the CLI error.
- Allow `BUILD_POOL_VM_SIZE` to change on an existing cluster. AzureRM rejected the change without a temporary pool name. See [build pool rotation](docs/operations.md#rotating-the-orch-vm-size).
- Hide credentials in routine Terraform and CLI output. For explicit retrieval see [secret rotation](docs/operations.md#secret-rotation). Changes to secrets injected into the Dashboard trigger a Container Apps revision.
- Show estimated sandbox memory headroom, node availability and recent activity on Overview. Prevent changes to a standby held by another operator or controller.
- Prefer separate system nodes for replicated Vector pods and protect one replica during voluntary evictions. Load the documentation's diagram renderer only on pages that use it.
- Add example settings, synthetic UI screenshots, checked TLS rendering, production Dashboard builds and the release checklist. The default budget now includes the two endpoints created by `.env.example`; use `--private-access` for the five-endpoint scenario.
- Check shell scripts with ShellCheck and scan the Git history and current files for secrets with gitleaks in `scripts/check.sh` and CI.

**Upgrade:** back up deployment files, ensure the build pool is ready, review `scripts/deploy.sh infra-plan`, then run the `infra`, `platform` and `dashboard` stages. Check the fixed Service IPs and verify the new Dashboard revision. Existing AKS clusters follow the [separate upgrade procedure](docs/operations.md#aks-and-node-images). Read the [recovery guide](docs/backup.md) before any migration.
