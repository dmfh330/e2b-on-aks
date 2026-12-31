import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('package_release', Path(__file__).parents[1] / 'scripts/package-release.py')
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class PackageInputsTest(unittest.TestCase):
    def test_only_public_sources(self):
        for path in ['.env', 'dashboard/.env.local', 'references/notes.md', 'terraform/backend.hcl',
                     'terraform/infra/prod.tfvars.json', 'terraform/local.tfstate.backup', 'dashboard/.next/out',
                     'terraform/p.tfplan', 'tests/real.verification.json', '../sibling.txt', 'dist/app.tgz']:
            self.assertFalse(release.allowed(Path(path)), path)
        for path in ['.env.example', 'examples/evaluation.env.example', 'charts/e2b/Chart.yaml',
                     'terraform/dashboard/.terraform.lock.hcl', 'docs/public/screens/nodes.png']:
            self.assertTrue(release.allowed(Path(path)), path)
