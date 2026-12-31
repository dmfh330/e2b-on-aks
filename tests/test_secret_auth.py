"""用假的 az 命令验证 PostgreSQL 密码认证、Redis 访问密钥的只读检查，不访问 Azure。"""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
FAKE_AZ = '''#!/usr/bin/env bash
case "$*" in
  *"postgres flexible-server list"*) echo "/subscriptions/s/resourceGroups/db/providers/Microsoft.DBforPostgreSQL/flexibleServers/pg1" ;;
  *"postgres flexible-server show"*) echo "$FAKE_PG" ;;
  *"redisenterprise list"*) echo "$FAKE_REDIS_CLUSTER" ;;
  *"redisenterprise database show"*) echo "$FAKE_REDIS" ;;
  *) exit 1 ;;
esac
'''


class SecretAuthTest(unittest.TestCase):
    def run_check(self, pg='Enabled', redis='Enabled', cluster='redis-x', server_id=''):
        with tempfile.TemporaryDirectory() as temp:
            az = Path(temp, 'az')
            az.write_text(FAKE_AZ)
            az.chmod(0o755)
            env = dict(PATH=f'{temp}:{os.environ["PATH"]}', ROOT=str(ROOT), AZURE_SUBSCRIPTION_ID='s', E2B_LANG='zh',
                       RESOURCE_GROUP='rg', POSTGRES_SERVER_ID=server_id,
                       FAKE_PG=pg, FAKE_REDIS=redis, FAKE_REDIS_CLUSTER=cluster)
            p = subprocess.run(['bash', '-eu', '-c', '''
                source scripts/lib/env.sh
                check_secret_auth pg1.postgres.database.azure.com
                printf '%s\\n' "${ENV_WARNINGS[@]}"
            '''], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stderr)
            return p.stdout.strip()

    def test_enabled_is_silent(self):
        self.assertEqual(self.run_check(), '')

    def test_pg_password_disabled(self):
        out = self.run_check(pg='Disabled')
        self.assertIn('PostgreSQL pg1 的密码认证为 Disabled', out)
        self.assertNotIn('Redis', out)

    def test_redis_keys_disabled(self):
        out = self.run_check(redis='Disabled')
        self.assertIn('Redis redis-x 的访问密钥认证为 Disabled', out)

    def test_redis_absent_on_first_deploy(self):
        self.assertEqual(self.run_check(redis='Disabled', cluster=''), '')

    def test_explicit_server_id(self):
        out = self.run_check(pg='Disabled', server_id='/subscriptions/s/resourceGroups/db/providers/'
                             'Microsoft.DBforPostgreSQL/flexibleServers/explicit')
        self.assertIn('PostgreSQL explicit', out)


if __name__ == '__main__':
    unittest.main()
