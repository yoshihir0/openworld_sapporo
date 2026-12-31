"""Builds a copy of the game to put on the web, holding one map only: citymap_public/.

Run:  python tools/make_public.py [map id]      (default: Minato Mirai)
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'citymap_public'

wanted = sys.argv[1] if len(sys.argv) > 1 else 'p4305393_14134634'
maps = json.loads((ROOT / 'public/maps/index.json').read_text(encoding='utf-8'))
place = next((m for m in maps if m['id'] == wanted), None)
if place is None:
    sys.exit(f'public/maps/index.json に {wanted} がありません')

npm = shutil.which('npm')
subprocess.run([npm, 'run', 'build', '--', '--outDir', str(OUT), '--emptyOutDir'], cwd=ROOT, check=True,
               env={**os.environ, 'VITE_PUBLIC_MAP': json.dumps(place, ensure_ascii=False)})

# the build copies all of public/: leave only the one map
for folder in (OUT / 'maps').iterdir():
    if folder.is_dir() and folder.name != wanted:
        shutil.rmtree(folder)
(OUT / 'maps/index.json').write_text(json.dumps([place], ensure_ascii=False), encoding='utf-8')

used = set()
listed = OUT / 'maps' / wanted / 'models.json'
if listed.exists():
    used = {m['file'] for m in json.loads(listed.read_text(encoding='utf-8'))}
for model in (OUT / 'models').glob('*.glb'):
    if model.name not in used:
        model.unlink()

# MIT: the notice has to go out with every copy, and the minified build drops it
shutil.copy(ROOT / 'LICENSE', OUT / 'LICENSE')

size = sum(f.stat().st_size for f in OUT.rglob('*') if f.is_file())
print(f'{OUT} を作りました（{place["name"]} のみ、{size / 1e6:.1f} MB）')
