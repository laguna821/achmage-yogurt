"""Prepare the packaged CPU acoustic helper; does not install/change an ASR model.
Use bundled Python after prepare:tools; cross builds install target wheels with host Python.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import shutil
import tarfile
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--python', required=True, help='Python that runs pip (host Python for cross builds)')
parser.add_argument('--resource-root', type=Path, help='Separate cross-build resources directory')
parser.add_argument('--platform', choices=['win32', 'darwin'], help='Cross-build wheel target (host Python performs installation only)')
args = parser.parse_args()
source = Path(__file__).resolve().parents[1] / 'resources' / 'audio'
root = (args.resource_root / 'audio') if args.resource_root else source
if root.resolve() != source.resolve():
    shutil.copytree(source, root, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
manifest = json.loads((root / 'manifest.json').read_text())
install = [args.python, '-m', 'pip', 'install', '--only-binary=:all:']
if args.platform:
    if not args.resource_root:
        parser.error('--platform requires --resource-root')
    site = args.resource_root / 'python' / ('Lib/site-packages' if args.platform == 'win32' else 'lib/python3.13/site-packages')
    install += ['--target', str(site), '--upgrade', '--no-compile', '--platform',
                'win_amd64' if args.platform == 'win32' else 'macosx_14_0_arm64',
                '--python-version', '313', '--implementation', 'cp', '--abi', 'cp313']
subprocess.run(install + ['sherpa-onnx==' + manifest['sherpa'], 'numpy==' + manifest['numpy']], check=True)

def verify_digest(name, blob, expected):
    actual = hashlib.sha256(blob).hexdigest()
    if actual != expected:
        raise ValueError(f'{name}: expected SHA-256 {expected}, received {actual}')

for a in manifest['assets']:
    target = root / a['file']
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == a['sha256']:
        continue
    with urllib.request.urlopen(a['url'], timeout=120) as response:
        blob = response.read()
    if 'member' in a:
        verify_digest(a['url'], blob, a['archiveSha256'])
        with tarfile.open(fileobj=io.BytesIO(blob), mode='r:bz2') as archive:
            blob = archive.extractfile(a['member']).read()
    verify_digest(a['file'], blob, a['sha256'])
    target.with_suffix('.part').write_bytes(blob)
    target.with_suffix('.part').replace(target)
print('CPU speech detection and speaker analysis prepared; Whisper unchanged.')
