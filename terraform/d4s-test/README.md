# Temporary D4s_v6 verification pool

**English** | [简体中文](README.zh-CN.md)

Only for original sandbox pools that still use `D4ds_v6`, to verify migration to `D4s_v6` during an authorized, isolated verification window. It is not part of `deploy.sh`. **Do not create a test pool of the same VM size again on a cluster that has already switched to D4s_v6**; use `--force-cross-node` for same-size multi-node verification instead. The test adds one `d4stest` node to the existing AKS cluster, reusing the sandbox subnet, taints, and roles. Once it joins, it receives normal sandbox requests; run it only when no other users are submitting work. It incurs extra VM and OS disk charges. Keep the same working directory and local state, and do not clean up the state files before deletion is confirmed.

Run from the repository root and make sure the Azure CLI has the subscription from `.env` selected. The old controller counted the test pool toward capacity, which once caused the original pool to scale from 2 to 3. The new version excludes the test pool through `agentpool=orch`; before testing, check that both the `orch-capacity` nodeSelector and the controller's `AGENT_POOL` point to `orch`. Record the original pool's node count, the placeholder replica count, and `TriggeredScaleUp` events before and after the test. Under low load, adding the test pool should not increase the original pool's replicas; if you are still running the old version, reserve extra quota and budget.

```bash
source .env
export TF_VAR_subscription_id="$AZURE_SUBSCRIPTION_ID" TF_VAR_resource_group_name="$RESOURCE_GROUP" TF_VAR_name="$NAME_PREFIX"
terraform -chdir=terraform/d4s-test init
terraform -chdir=terraform/d4s-test plan
# Only one pool should be added
terraform -chdir=terraform/d4s-test apply
kubectl get nodes -l agentpool=d4stest -o wide
kubectl -n e2b get pod -l app.kubernetes.io/name=orchestrator -o wide
```

Set up the SDK environment following the [verification steps](../../docs/verification.md). After confirming that the test node passes preflight and is visible to the API, run:

```bash
uv run scripts/verify-multinode.py --count 6 --min-nodes 3 --require-node-prefix aks-d4stest- --d4s-round-trip --io-seconds 120
```

First confirm that no other sandboxes are running. The script checks VM sizes by the Kubernetes `node.kubernetes.io/instance-type` label. It picks a sandbox on the test node, then continuously writes, `fsync`s, and reads back on both VM sizes, making the round trip D4s_v6 → D4ds_v6 → D4s_v6 and checking placement and SHA-256 each time. Ready nodes of the non-target size are temporarily set to `standby` only for the duration of each resume request. **On the return leg, usually only the test node can accept new work**, so do not run this on a cluster with production traffic. If it is forcibly terminated, check `statusOwner` in `/nodes`, restore the nodes touched by this run using the matching `verify-…` owner from the log, and do not forcibly override maintenance states set by others.

When finished, drain the test node following [node maintenance](../../docs/operations.md#node-maintenance-draining-a-sandbox-node), and clean up after confirming there are no sandboxes and no work in progress. Do not delete the existing `orch` pool.

```bash
terraform -chdir=terraform/d4s-test destroy
az aks nodepool list --subscription "$AZURE_SUBSCRIPTION_ID" -g "$RESOURCE_GROUP" --cluster-name "aks-$NAME_PREFIX" --query '[].name'
```
