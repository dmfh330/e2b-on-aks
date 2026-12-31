# /// script
# requires-python = ">=3.10"
# dependencies = ["pyyaml==6.0.3"]
# ///
"""Validate rendered API objects against Kubernetes and the pinned releases' public CRDs."""

import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.request import urlopen

import yaml

ROOT = Path(__file__).resolve().parents[1]


def default(file, key):
    text = (ROOT / 'terraform' / file / 'variables.tf').read_text()
    block = re.search(rf'variable "{key}"\s*{{(.*?)\n}}', text, re.S)[1]
    return re.search(r'default\s*=\s*"(v?[0-9.]+)"', block)[1]


def main():
    gateway = default('platform', 'envoy_gateway_version')
    certificate = default('platform', 'cert_manager_version')
    version = default('infra', 'kubernetes_version')
    version += '.0' if version.count('.') == 1 else ''
    sources = [f'https://github.com/cert-manager/cert-manager/releases/download/{certificate}/cert-manager.crds.yaml',
               f'https://github.com/envoyproxy/gateway/releases/download/v{gateway}/install.yaml']
    common = ('storage.accountName=example,kubeletClientId=test,ingressIP=192.0.2.1,'
              'ingress.publicIP.name=example,ingress.publicIP.resourceGroup=demo')
    extended = ('buildReaper.enabled=true,buildReaper.clientId=c,buildReaper.subscriptionId=s,'
                'buildReaper.resourceGroup=r,buildReaper.clusterName=k,buildReaper.dashboardControl=true,'
                'opsAlerts.enabled=true,domain=e2b.example.invalid,ingress.tls.resourceGroup=g,'
                'ingress.tls.subscriptionId=00000000-0000-4000-8000-000000000000,'
                'ingress.tls.managedIdentityClientId=00000000-0000-4000-8000-000000000000,'
                'api.replicas=3,vector.replicas=3,clientProxy.replicas=3')
    with tempfile.TemporaryDirectory() as tmp:
        for url in sources:
            with urlopen(url, timeout=30) as response:
                objects = response.read()
            for obj in yaml.safe_load_all(objects):
                if not obj or obj.get('kind') != 'CustomResourceDefinition':
                    continue
                spec = obj['spec']
                for schema in spec['versions']:
                    if not schema.get('served'):
                        continue
                    filename = f"{spec['names']['kind'].lower()}_{schema['name']}.json"
                    if not re.fullmatch(r'[a-z0-9]+_[a-z0-9]+\.json', filename):
                        raise ValueError('Invalid schema name')
                    (Path(tmp) / filename).write_text(json.dumps(schema['schema']['openAPIV3Schema']))
        for flags in (common, f'{common},{extended}'):
            data = subprocess.check_output(['helm', 'template', 'e2b', 'charts/e2b', '--kube-version', version,
                                            '--set', flags], cwd=ROOT)
            subprocess.run(['kubeconform', '-schema-location', 'default', '-schema-location',
                            tmp + '/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json', '-kubernetes-version', version,
                            '-summary', '-strict'], input=data, check=True)


if __name__ == '__main__':
    main()
