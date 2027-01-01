"""Run the actual CLI against disposable files and command doubles. No Azure access."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SUB = '00000000-0000-4000-8000-000000000000'
AZ = r'''#!/bin/bash
echo "az $1 $2" >> "$CALLS"
case "$1 $2" in
  'account show') echo Enabled ;;
  'provider show')
    [[ -z ${FAIL_PROVIDER-} ]] || { echo 'ERROR: provider query failed' >&2; exit 2; }
    echo "${PROVIDER_STATE:-Registered}" ;;
  'group exists')
    [[ ${FAIL_GROUP-} != exists ]] || { echo 'ERROR: group query failed' >&2; exit 2; }
    echo "${GROUP_EXISTS:-true}" ;;
  'group show')
    [[ ${FAIL_GROUP-} != show ]] || { echo 'ERROR: group query failed' >&2; exit 2; }
    echo eastus2 ;;
  'aks list') echo '[{"power":"Running","pools":[{"name":"system","vmSize":"Standard_D4as_v6","count":1},{"name":"orch","vmSize":"Standard_D4s_v6","count":2},{"name":"build","vmSize":"Standard_D4ds_v6","count":1}]}]' ;;
  'rest --method')
    if [[ "$*" == *"/subscriptions/$AZURE_SUBSCRIPTION_ID/locations?"* ]]; then
      [[ -z ${FAIL_LOCATIONS-} ]] || { echo 'ERROR: region query failed' >&2; exit 2; }
      echo eastus2
    else cat skus.json; fi ;;
  'vm list-usage') echo '[{"name":{"value":"cores"},"currentValue":16,"limit":24}]' ;;
  'redisenterprise list'|'postgres flexible-server'|'storage blob') exit 0 ;;
  *) exit 72 ;;
esac
'''
TF = r'''#!/bin/bash
stage=${1##*/}
echo "$stage $2 ${3-} ${4-}" >> "$CALLS"
if [[ "$stage:$2" == "${FAIL:-none}" ]]; then exit 42; fi
case "$2" in
  init|apply|destroy) exit 0 ;;
  state) [[ $stage == "${EMPTY:-none}" ]] || echo managed ;;
  output)
    case "${4-}" in
      subscription_id) echo "$AZURE_SUBSCRIPTION_ID" ;;
      api_url) echo https://api.example.invalid ;;
      dashboard_url) echo https://dashboard.example.invalid ;;
      dashboard_auth_mode) echo "${CURRENT_MODE:-token}" ;;
      cluster_name) echo aks-e2b ;;
      sdk_env) echo SECRET_SDK ;;
      dashboard_token) echo SECRET_DASHBOARD ;;
      *) echo SECRET_LEGACY_OUTPUT ;;
    esac ;;
  *) exit 99 ;;
esac
'''


class DeployTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        scripts = self.root / 'scripts'
        scripts.mkdir()
        shutil.copytree(ROOT / 'scripts/lib', scripts / 'lib')
        for name in ('deploy.sh', 'destroy.sh'):
            shutil.copy(ROOT / 'scripts' / name, scripts / name)
        shutil.copy(ROOT / '.env.example', self.root / '.env')
        for name in ('bootstrap', 'infra', 'platform', 'dashboard'):
            (self.root / 'terraform' / name).mkdir(parents=True)
        (self.root / 'terraform/bootstrap/terraform.tfstate').write_text('{"name": "e2b-on-aks"}')
        (self.root / 'terraform/backend.hcl').write_text('resource_group_name = "e2b-on-aks"\nstorage_account_name = "teststate"\n')
        self.calls = self.root / 'calls'
        (self.root / 'bin').mkdir()
        for name, code in [('az', AZ), ('terraform', TF), ('kubectl', '#!/bin/bash\nexit 73'),
                           ('kubelogin', '#!/bin/bash\nexit 73'), ('getent', '#!/bin/bash\nexit 0')]:
            file = self.root / 'bin' / name
            file.write_text(code)
            file.chmod(0o700)

    def cli(self, *args, script='deploy.sh', answers='', **extra):
        self.calls.write_text('')
        env = dict(PATH=f'{self.root}/bin:{os.environ["PATH"]}', CALLS=str(self.calls),
                   AZURE_SUBSCRIPTION_ID=SUB, PG_CONNECTION='postgresql://demo@example.invalid/e2b?sslmode=verify-full')
        env.update(extra)
        return subprocess.run(['bash', f'scripts/{script}', *args], env=env, cwd=self.root,
                              capture_output=True, text=True, input=answers, timeout=10)

    def test_failure_does_not_continue_or_report_success(self):
        for stage in ('platform', 'dashboard'):
            for op in ('init', 'apply'):
                with self.subTest(stage=stage, op=op):
                    p = self.cli(stage, FAIL=f'{stage}:{op}')
                    self.assertEqual(p.returncode, 42, p.stderr)
                    self.assertNotIn('Deployment complete', p.stdout)
                    self.assertNotIn(' output -raw api_url', self.calls.read_text())
                    if op == 'init':
                        self.assertNotIn(' apply ', self.calls.read_text())

    def test_non_compute_stages_skip_quota_and_do_not_print_credentials(self):
        for stage in ('platform', 'dashboard', 'output'):
            p = self.cli(stage)
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertIn('https://api.example.invalid', p.stdout)
            self.assertNotIn('SECRET_', p.stdout + p.stderr)
            self.assertNotIn('az vm', self.calls.read_text())
            self.assertNotIn('az aks', self.calls.read_text())

    def test_check_uses_current_pool_sizes_instead_of_full_initial_quota(self):
        skus = [{'name': f'Standard_D4{family}_v6', 'resourceType': 'virtualMachines', 'family': family,
                 'capabilities': [{'name': 'vCPUs', 'value': 4}, {'name': 'MemoryGB', 'value': 16}]}
                for family in ('as', 's', 'ds')]
        (self.root / 'skus.json').write_text(json.dumps({'value': skus}))
        p = self.cli('check')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('az aks list', self.calls.read_text())
        self.assertIn('az vm list-usage', self.calls.read_text())
        self.assertNotIn('az aks get-versions', self.calls.read_text())
        self.assertNotIn(' apply ', self.calls.read_text())

    def test_region_check_separates_query_failure_from_unavailable_region(self):
        p = self.cli('platform', FAIL_LOCATIONS='1')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('region query failed', p.stderr)
        self.assertNotIn('AZURE_LOCATION=', p.stderr)
        p = self.cli('platform', AZURE_LOCATION='westus2')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('AZURE_LOCATION=westus2 is unavailable', p.stderr)
        self.assertNotIn(' apply ', self.calls.read_text())

    def test_provider_check_separates_query_failure_from_unregistered(self):
        p = self.cli('platform', FAIL_PROVIDER='1')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('provider query failed', p.stderr)
        self.assertNotIn('az provider register', p.stderr)
        p = self.cli('platform', PROVIDER_STATE='NotRegistered')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('az provider register', p.stderr)
        self.assertNotIn(' apply ', self.calls.read_text())

    def test_group_query_failure_is_not_treated_as_a_missing_group(self):
        for command in ('exists', 'show'):
            with self.subTest(command):
                p = self.cli('platform', FAIL_GROUP=command)
                self.assertNotEqual(p.returncode, 0)
                self.assertIn('group query failed', p.stderr)
                self.assertIn('Could not query RESOURCE_GROUP', p.stderr)
        self.assertNotIn(' apply ', self.calls.read_text())
        self.calls.write_text('')
        p = self.cli('bootstrap', GROUP_EXISTS='false')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn('az group show', self.calls.read_text())

    def test_examples_use_known_settings_and_keep_two_hosts(self):
        def settings(path):
            return dict(s.split('=', 1) for s in path.read_text().splitlines() if s and s[0].isupper())
        defaults = settings(ROOT / '.env.example')
        for path in (ROOT / 'examples').glob('*.env.example'):
            values = settings(path)
            self.assertFalse(values.keys() - defaults.keys(), path)
            self.assertGreaterEqual(int((defaults | values)['ORCH_POOL_MIN_COUNT'].strip('"')), 2)
            if path.name == 'evaluation.env.example':
                self.assertTrue(values.items() <= defaults.items())

    def test_output_requires_explicit_opt_in(self):
        p = self.cli('output', '--show-secrets')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('SECRET_SDK', p.stdout)
        self.assertIn('SECRET_DASHBOARD', p.stdout)
        self.assertNotIn('SECRET_LEGACY_OUTPUT', p.stdout)
        self.assertEqual(self.cli('all', '--show-secrets').returncode, 2)

    def test_reject_placeholder_without_printing_value(self):
        p = self.cli('check', PG_CONNECTION='postgresql://example:SECRET_PASSWORD@<server>/db')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('PG_CONNECTION', p.stderr)
        self.assertNotIn('SECRET_PASSWORD', p.stdout + p.stderr)

    def test_auth_mode_and_build_window_guards(self):
        admin = json.dumps({SUB: 'Administrator'})
        for options in [dict(DASHBOARD_AUTH_MODE='entra'), dict(DASHBOARD_ENTRA_ROLES=admin),
                        dict(DASHBOARD_AUTH_MODE='entra', DASHBOARD_ENTRA_ROLES=json.dumps({SUB: 'Viewer'})),
                        dict(DASHBOARD_AUTH_MODE='entra', DASHBOARD_ENTRA_ROLES=admin, DASHBOARD_TOKEN='x' * 20),
                        dict(DASHBOARD_BUILD_CONTROL='true', BUILD_POOL_AUTO_STOP_MINUTES='15'),
                        dict(DASHBOARD_BUILD_CONTROL='true', DASHBOARD_AUTH_MODE='entra', DASHBOARD_ENTRA_ROLES=admin),
                        dict(OPS_ALERT_WEBHOOK_URL='http://example.invalid/hidden-value')]:
            p = self.cli('dashboard', **options)
            self.assertNotEqual(p.returncode, 0, options.keys())
            self.assertNotIn('hidden-value', p.stderr)
            self.assertNotIn(' apply ', self.calls.read_text())
        p = self.cli('dashboard', DASHBOARD_AUTH_MODE='entra', DASHBOARD_ENTRA_ROLES=admin,
                     DASHBOARD_BUILD_CONTROL='true', BUILD_POOL_AUTO_STOP_MINUTES='60')
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_cannot_downgrade_to_a_token_unattended(self):
        self.assertNotEqual(self.cli('dashboard', CURRENT_MODE='entra').returncode, 0)
        self.assertNotIn(' apply ', self.calls.read_text())
        p = self.cli('output', '--show-secrets', CURRENT_MODE='entra')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('Microsoft Entra', p.stdout)
        self.assertNotIn('SECRET_DASHBOARD', p.stdout)

    def test_zone_syntax_and_minimum_counts(self):
        for zones in ['1', '1,1', '1,4', '1,2,3']:
            p = self.cli('platform', AKS_AVAILABILITY_ZONES=zones)
            self.assertNotEqual(p.returncode, 0)
            self.assertNotIn(' apply ', self.calls.read_text())
        p = self.cli('platform', AKS_AVAILABILITY_ZONES='1,2', SYSTEM_POOL_MIN_COUNT='2')
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_unreadable_state_always_stops_before_first_delete(self):
        for stage in ('dashboard', 'platform', 'infra'):
            p = self.cli('--skip-unreachable-platform', script='destroy.sh', FAIL=f'{stage}:state',
                         answers='e2b-on-aks\nskip-e2b-on-aks\n')
            self.assertNotEqual(p.returncode, 0)
            self.assertNotIn(' destroy ', self.calls.read_text())

    def test_platform_destroy_failure_preserves_infra(self):
        p = self.cli('--all', script='destroy.sh', FAIL='platform:destroy', answers='e2b-on-aks\n')
        self.assertEqual(p.returncode, 42, p.stderr)
        self.assertNotIn('infra destroy', self.calls.read_text())
        self.assertNotIn('bootstrap destroy', self.calls.read_text())

    def test_skip_needs_second_confirmation_and_readable_state(self):
        for answer in ('wrong', 'skip-e2b-on-aks'):
            p = self.cli('--skip-unreachable-platform', script='destroy.sh', answers=f'e2b-on-aks\n{answer}\n')
            self.assertEqual(p.returncode == 0, answer != 'wrong', p.stderr)
            self.assertNotIn('platform destroy', self.calls.read_text())
            self.assertEqual('infra destroy' in self.calls.read_text(), answer != 'wrong')

    def test_group_mismatch_aborts(self):
        p = self.cli(script='destroy.sh', answers='e2b-on-aks\n', RESOURCE_GROUP='other')
        self.assertNotEqual(p.returncode, 0)
        self.assertNotIn(' destroy ', self.calls.read_text())
