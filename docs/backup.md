# Backup, restore, and taking over from a new machine

**English** | [简体中文](zh/backup.md)

## Where the data lives

| Data | Location | Existing protection | Impact of loss |
|---|---|---|---|
| Templates, snapshots of paused sandboxes | `templates` container in the runtime storage account | Blob and container soft delete, 7 days each; the deployment script refuses to recreate the account and containers | Templates and paused sandboxes are unusable |
| Build cache | `build-cache` container | Expires after 30 days, can be regenerated | The next build is slower |
| Team, template, and snapshot records | Your own PostgreSQL | Managed by you | The platform is unavailable |
| Metrics, logs, events, egress audit | ClickHouse data disk `data-clickhouse-0` | **None**; expires automatically by retention period | Historical observability data is lost; sandboxes are not affected |
| Terraform state (infra, platform, dashboard) | `tfstate` container in the state storage account | Versioning, soft delete for 14 days | Terraform cannot take over the existing resources |
| bootstrap state, `backend.hcl`, `.env` | Local on the deployment machine (not in git) | **None**; back them up yourself | See "Taking over from a new machine" |
| Sandbox access token seed, component passwords | platform state and `e2b-secrets` | Follows state | Issued tokens become invalid |

Redis holds only runtime state and does not need to be backed up.

## Taking over from a new machine

`.env`, `terraform/backend.hcl`, and `terraform/bootstrap/terraform.tfstate` contain secrets or deployment identifiers and are not committed to git. After deployment, store these three files in a controlled, secure location (such as a password manager or Key Vault). On the new machine:

1. Install the tools listed in [deployment.md](deployment.md), clone the repository, put the three backed-up files back in their original paths, and run `az login`.
2. When public access is disabled on the state account (`STATE_PE_*` is set), the new machine must be in the same VNet, or be able to reach the private endpoint through that VNet.
3. Run `scripts/deploy.sh check`; once it passes, run `scripts/deploy.sh infra-plan` to confirm there are no unexpected changes.
4. `az aks get-credentials -g <resource-group> -n aks-<NAME_PREFIX> && kubelogin convert-kubeconfig -l azurecli`.
5. If the currently signed-in identity differs from the original deployer, the `infra` and `bootstrap` plans will move the deployer's role assignments to the new identity; confirm before applying.

After running `bootstrap` again, remember to update the backed-up state file.

## Restoring accidentally deleted templates or snapshots

This must be run on a machine that can reach the storage private endpoint, and is possible within 7 days.

```bash
ACCOUNT=$(terraform -chdir=terraform/infra output -raw storage_account_name)

# The whole container was deleted: find the version number, then restore
az storage container list --account-name "$ACCOUNT" --auth-mode login --include-deleted \
  --query "[?deleted].{name:name,version:version}" -o table
az storage container restore --account-name "$ACCOUNT" --auth-mode login --name templates --deleted-version <version>

# Individual blobs were deleted
az storage blob list --account-name "$ACCOUNT" -c templates --auth-mode login --include d \
  --query "[?deleted].name" -o tsv
az storage blob undelete --account-name "$ACCOUNT" -c templates --auth-mode login --name <blob-name>
```

After more than 7 days, or if the account itself was deleted, the method above cannot restore the data. If you need a longer protection period, increase the number of days in `terraform/infra/storage.tf` (deleted data is billed as usual during the retention period).

## Restoring Terraform state

The state account has versioning enabled:

```bash
SA=$(sed -n 's/^storage_account_name *= *"\(.*\)"/\1/p' terraform/backend.hcl)
az storage blob list --account-name "$SA" -c tfstate --auth-mode login --include v \
  --prefix infra.tfstate --query "[].{version:versionId,time:properties.lastModified}" -o table
az storage blob download --account-name "$SA" -c tfstate --auth-mode login -n infra.tfstate \
  --version-id <version> -f /tmp/infra.tfstate
```

After confirming the content is correct, write it back with `terraform state push` in the corresponding module directory. Writing it back overwrites the current state, so stop other Terraform operations first.

## Upgrades involving database migrations

E2B migrations are not guaranteed to be reversible. Before upgrading:

1. Stop accepting new work and drain the sandboxes.
2. Note the UTC time as the restore point. With Azure Database for PostgreSQL Flexible Server, use [point-in-time restore](https://learn.microsoft.com/azure/postgresql/flexible-server/concepts-backup-restore) to restore to a **new** server, then point `PG_CONNECTION` to it.
3. If you need to keep observability data, snapshot the ClickHouse disk (with this project's tags):

   ```bash
   DISK=$(kubectl get pv "$(kubectl -n e2b get pvc data-clickhouse-0 -o jsonpath='{.spec.volumeName}')" \
     -o jsonpath='{.spec.csi.volumeHandle}')
   az snapshot create -g <resource-group> -n clickhouse-$(date +%Y%m%d) --source "$DISK" \
     --tags $(terraform -chdir=terraform/infra output -json tags | jq -r 'to_entries[] | "\(.key)=\(.value)"')
   ```

PostgreSQL and Blob have no common restore point: after the database is rolled back, records of templates and snapshots created after the restore point disappear (the files in Blob become orphans); records deleted after the restore point reappear, but files deleted more than 7 days ago can no longer be recovered. After restoring, verify once by creating a sandbox and once by resuming a paused sandbox.

The steps for restoring the ClickHouse disk from a snapshot have not yet been field tested.
