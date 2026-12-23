"""入口安全配置的渲染检查、回收器租约读取，以及文档内部链接。无需集群。"""

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest


ROOT = Path(__file__).resolve().parents[1]
CHART_BASE = ['--set', 'storage.accountName=a', '--set', 'kubeletClientId=x', '--set', 'ingressIP=192.0.2.1',
              '--set', 'ingress.publicIP.name=p', '--set', 'ingress.publicIP.resourceGroup=r']
INTERNAL = ['--set', 'api.internalLoadBalancer.ip=10.40.3.249']


@unittest.skipUnless(shutil.which('helm'), 'helm not installed')
class ExposureTest(unittest.TestCase):
    def render(self, template, *args):
        p = subprocess.run(['helm', 'template', 't', str(ROOT / 'charts/e2b'), *CHART_BASE, *args,
                            '--show-only', f'templates/{template}'], capture_output=True, text=True)
        return p.stdout

    def test_plain_http_ingress_drops_admin_token(self):
        self.assertIn('remove: [X-Admin-Token]', self.render('gateway.yaml', *INTERNAL))
        self.assertIn('name: api-internal', self.render('api.yaml', *INTERNAL))

    def test_admin_token_kept_without_internal_path_or_with_tls(self):
        self.assertNotIn('X-Admin-Token', self.render('gateway.yaml'))
        self.assertNotIn('X-Admin-Token', self.render('gateway.yaml', *INTERNAL, '--set', 'domain=e2b.example.com'))

    def test_metadata_block_needs_pod_cidr(self):
        self.assertNotIn('DaemonSet', self.render('imds-guard.yaml'))
        out = self.render('imds-guard.yaml', '--set', 'podMetadataBlock.podCidr=10.244.0.0/16')
        self.assertIn('value: "10.244.0.0/16"', out)


@unittest.skipUnless(shutil.which('bash'), 'bash not installed')
class ReaperLeaseTest(unittest.TestCase):
    def lease(self, curl):
        source = (ROOT / 'charts/e2b/templates/build-reaper.yaml').read_text()
        start = source.index('                  lease_until() {')
        function = textwrap.dedent(source[start:source.index('                  check_lease() {')])
        with tempfile.TemporaryDirectory() as temp:
            stub = Path(temp, 'curl')
            stub.write_text('#!/bin/sh\nfor a; do [ "$prev" = -o ] && out="$a"; prev="$a"; done\n' + curl + '\n')
            stub.chmod(0o755)
            script = 'set -euo pipefail\ncat() { echo x; }\n' + function.replace('/work/lease', f'{temp}/lease') + \
                     'until=$(lease_until)\necho "$until"\n'
            return subprocess.run(['bash', '-c', script], capture_output=True, text=True,
                                  env=dict(os.environ, PATH=f'{temp}:{os.environ["PATH"]}'))

    def test_missing_lease_is_expired(self):
        p = self.lease('printf 404')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, '0'), p.stderr)

    def test_existing_lease(self):
        p = self.lease('echo \'{"data":{"until":"1900000000"}}\' >"$out"; printf 200')
        self.assertEqual((p.returncode, p.stdout.strip()), (0, '1900000000'), p.stderr)

    def test_read_error_keeps_pool(self):
        for curl in ('printf 403', 'exit 28'):
            self.assertNotEqual(self.lease(curl).returncode, 0, curl)


def anchors(path):
    """GitHub 风格的标题锚点。"""
    found, fenced = set(), False
    for line in path.read_text().splitlines():
        if line.lstrip().startswith('```'):
            fenced = not fenced
        elif not fenced and line.startswith('#'):
            title = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', line.lstrip('#').strip())
            found.add(re.sub(r'[^\w\- ]', '', title.lower()).replace(' ', '-'))
    return found


def docs_pages():
    docs = ROOT / 'docs'
    return sorted(p for p in docs.rglob('*.md') if 'node_modules' not in p.parts)


def markdown_sources():
    top = ['README', 'SECURITY', 'terraform/d4s-test/README']
    return [ROOT / f'{name}{suffix}' for name in top for suffix in ('.md', '.zh-CN.md')] + docs_pages()


class DocLinkTest(unittest.TestCase):
    def test_every_doc_has_both_languages(self):
        docs = ROOT / 'docs'
        pages = [p.relative_to(docs) for p in docs_pages()]
        english = {p for p in pages if p.parts[0] != 'zh'}
        chinese = {p.relative_to('zh') for p in pages if p.parts[0] == 'zh'}
        self.assertEqual(sorted(english ^ chinese), [])

    def test_site_links_in_readme_resolve(self):
        broken = []
        for readme in ('README.md', 'README.zh-CN.md'):
            for link in re.findall(r'\]\((https://[^)\s]+\.github\.io/e2b-on-aks/[^)\s]*)\)', (ROOT / readme).read_text()):
                page, _, anchor = link.split('/e2b-on-aks/', 1)[1].partition('#')
                if not page or page.endswith('/'):
                    page += 'README' if page.endswith('reports/') else 'index'
                path = ROOT / 'docs' / f'{page}.md'
                if not path.exists() or (anchor and anchor not in anchors(path)):
                    broken.append(f'{readme}: {link}')
        self.assertEqual(broken, [])

    def test_internal_links_resolve(self):
        broken = []
        for source in markdown_sources():
            fenced = False
            for line in source.read_text().splitlines():
                if line.lstrip().startswith('```'):
                    fenced = not fenced
                    continue
                if fenced:
                    continue
                for link in re.findall(r'\]\(([^)\s]+)\)', re.sub(r'`[^`]*`', '', line)):
                    if re.match(r'[a-z]+:', link):
                        continue
                    target, _, anchor = link.partition('#')
                    path = (source.parent / target.replace('%20', ' ')).resolve() if target else source
                    if not path.exists() or (anchor and path.suffix == '.md' and anchor not in anchors(path)):
                        broken.append(f'{source.relative_to(ROOT)}: {link}')
        self.assertEqual(broken, [])


if __name__ == '__main__':
    unittest.main()
