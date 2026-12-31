#!/usr/bin/env python3
"""Prepare local release artifacts. Never publishes, pushes, tags or contacts Azure."""

import argparse
import hashlib
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TOP = {'charts', 'dashboard', 'docs', 'examples', 'scripts', 'terraform', 'tests', '.github'}
ROOT_FILES = {'.env.example', '.gitignore', 'LICENSE', 'NOTICE', 'AGENTS.md', 'CLAUDE.md'} | {
    name + suffix for name in ('README', 'SECURITY', 'CHANGELOG', 'CONTRIBUTING') for suffix in ('.md', '.zh-CN.md')
}
BLOCKED = {'.git', '.terraform', '.next', 'node_modules', '__pycache__', '.venv', 'references',
           'backend.hcl', 'tfplan', 'dist', 'cache', 'crash.log'}


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def allowed(path):
    if path.is_absolute() or '..' in path.parts or BLOCKED.intersection(path.parts):
        return False
    if len(path.parts) == 1 and path.name not in ROOT_FILES:
        return False
    if len(path.parts) > 1 and path.parts[0] not in TOP:
        return False
    name = path.name.lower()
    if (name.startswith('.env') or '.env.' in name) and not name.endswith('.env.example'):
        return False
    return not ('.tfstate' in name or '.tfvars' in name or name.endswith(('.tfplan', '.key', '.pem', '.pfx',
                                                                        '.log', '.verification.json', '.env')))


def sources(preview):
    if not preview and git('status', '--porcelain'):
        raise SystemExit('A release requires a clean checkout. Use --preview for a local candidate.')
    paths = git('ls-files', '-z', '--cached', *(['--others', '--exclude-standard'] if preview else []))
    files = sorted(Path(s.decode()) for s in paths.split(b'\0') if s)
    for path in files:
        source = ROOT / path
        if not allowed(path) or not source.is_file() or source.is_symlink() or source.resolve() != source:
            raise SystemExit('Unexpected release input. Review tracked files, local configuration and ignored paths.')
    return files


def package(out, preview):
    files = sources(preview)
    ref = 'preview' if preview else git('rev-parse', '--short=12', 'HEAD').decode().strip()
    name = f'e2b-on-aks-{ref}'
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        archive = tmp / f'{name}.tar.gz'
        with tarfile.open(archive, 'w:gz') as tar:
            for path in files:
                info = tar.gettarinfo(str(ROOT / path), arcname=f'{name}/{path}')
                info.uid = info.gid = 0
                info.uname = info.gname = ''
                with (ROOT / path).open('rb') as f:
                    tar.addfile(info, f)
        # Keep ignored files out of the Helm package too. Verify the archive contents before use.
        tree = tmp / 'chart'
        with tarfile.open(archive) as tar:
            for path in files:
                member = tar.getmember(f'{name}/{path}')
                if not member.isfile():
                    raise SystemExit('Source archive contains a non-regular member')
                data = tar.extractfile(member).read()
                if (ROOT / path).read_bytes() != data:
                    raise SystemExit('Source changed while building the archive')
                if path.parts[:2] == ('charts', 'e2b'):
                    target = tree / path.relative_to('charts/e2b')
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
        subprocess.run(['helm', 'package', str(tree), '--destination', str(tmp)], check=True)
        chart, = tmp.glob('*.tgz')
        if not re.fullmatch(r'e2b-\d+\.\d+\.\d+\.tgz', chart.name):
            raise SystemExit('Unexpected chart name or version')
        args = ['--kube-version', '1.37.0', '--set', 'storage.accountName=demo,kubeletClientId=test,ingressIP=192.0.2.1,ingress.publicIP.name=p,ingress.publicIP.resourceGroup=r']
        for extra in ([], ['--set', 'api.replicas=2,clientProxy.replicas=2,vector.replicas=2,domain=e2b.example.com,ingress.tls.subscriptionId=test,ingress.tls.resourceGroup=test,ingress.tls.managedIdentityClientId=test']):
            renders = [subprocess.check_output(['helm', 'template', 'e2b', str(source), *args, *extra])
                       for source in (tree, chart)]
            if renders[0] != renders[1]:
                raise SystemExit('Packaged chart differs from the archived sources')
        sums = tmp / 'SHA256SUMS'
        sums.write_text(''.join(f'{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n' for p in (archive, chart)))
        out.mkdir(parents=True, exist_ok=True)
        if any(out.iterdir()):
            raise SystemExit('Use a new or empty output directory')
        for artifact in (archive, chart, sums):
            shutil.copyfile(artifact, out / artifact.name)
    print(f'{len(files)} source files, verified HTTP and HTTPS chart renders. Artifacts: {out}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--preview', action='store_true', help='Include local edits and untracked, non-ignored sources')
    parser.add_argument('--output', type=Path, default=ROOT / 'dist')
    opts = parser.parse_args()
    package(opts.output, opts.preview)
