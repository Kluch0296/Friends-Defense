"""Packs the artist enemy animation strips (art-src/enemies/anim/*.png, 256 px frames) into small lossy WebP strips
for the browser: public/art/enemies/<id>-walk.webp, <id>-attack.webp and anim.json.
Frame size depends on how large the monster is drawn (ENEMY_INFO size in cells): small monsters 128 px, mid 192 px, bosses 256 px.
The help page uses one WebP contact sheet of the first walk frames.
Usage: python tools/art/pack_enemy_anim.py [--portraits-only]"""
import argparse
import json
import re
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[2]
src = root / 'art-src/enemies/anim'
out = root / 'public/art/enemies'
QUALITY = 80

def sizes():
    text = (root / 'src/shared/enemies.ts').read_text(encoding='utf8')
    return {m[1]: float(m[2]) for m in re.finditer(r"'?([a-z-]+)'?:\{name:'[^']*',family:'[^']*',klass:'[^']*',size:([0-9.]+)", text)}

def frame_for(size):
    return 128 if size < 1.5 else 192 if size < 2.5 else 256

def pack(file, frames, frame):
    strip = Image.open(file).convert('RGBA')
    fs = strip.width // frames
    assert strip.height == fs and fs * frames == strip.width, (file, strip.size, frames)
    result = Image.new('RGBA', (frame * frames, frame))
    for i in range(frames):
        cell = strip.crop((i * fs, 0, (i + 1) * fs, fs))
        if frame != fs:
            cell = cell.resize((frame, frame), Image.LANCZOS)
        result.paste(cell, (i * frame, 0))
    return result

def write_manifest(meta):
    columns, tile = 6, 96
    monsters = meta['monsters']
    rows = (len(monsters) + columns - 1) // columns
    portraits = Image.new('RGBA', (columns * tile, rows * tile))
    for index, kind in enumerate(sorted(monsters)):
        frame = monsters[kind]['frame']
        with Image.open(out / f'{kind}-walk.webp') as strip:
            first = strip.crop((0, 0, frame, frame)).convert('RGBA')
        first = first.resize((tile, tile), Image.Resampling.LANCZOS)
        portraits.paste(first, (index % columns * tile, index // columns * tile))
    portraits.save(out.parent / 'help-enemies.webp', 'WEBP', quality=80, method=6)
    meta['portraits'] = {'columns': columns, 'tile': tile}
    (out / 'anim.json').write_text(json.dumps(meta, indent=1), encoding='utf8')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--portraits-only', action='store_true', help='Use the existing packed walk strips.')
    args = parser.parse_args()
    if args.portraits_only:
        write_manifest(json.loads((out / 'anim.json').read_text(encoding='utf8')))
        return

    meta = json.loads((src / 'anim.json').read_text(encoding='utf8'))
    size = sizes()
    packed = {}
    total = 0
    for kind, m in meta['monsters'].items():
        frame = frame_for(size[kind])
        entry = {'frame': frame}
        for name in ('walk', 'attack'):
            spec = m[name]
            image = pack(src / spec['file'], spec['frames'], frame)
            target = out / f'{kind}-{name}.webp'
            image.save(target, 'WEBP', quality=QUALITY, method=6, alpha_quality=95)
            total += target.stat().st_size
            entry[name] = {k: v for k, v in spec.items() if k != 'file'}
        packed[kind] = entry
    write_manifest({'version': 1, 'facing': meta['facing'], 'monsters': packed})
    print(f'{len(packed)} monsters, {total / 1e6:.2f} MB')


if __name__ == '__main__':
    main()
