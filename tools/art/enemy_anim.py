"""Build walk + attack animations for every enemy sprite in public/art/enemies.

    python tools/art/enemy_anim.py                 # all monsters
    python tools/art/enemy_anim.py wraith ram      # only these
    python tools/art/enemy_anim.py --size 256 --preview

Output (public/art/enemies/anim/):
    <id>-walk.png     horizontal strip, n_walk frames of SIZE x SIZE
    <id>-attack.png   horizontal strip, n_attack frames
    anim.json         frame counts, suggested fps, attack hit frame
Preview (--preview, tools/art/out/enemy-anim/): <id>.webp loops (walk x2 then attack) and sheet PNGs.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

from anim_engine import frames, to_image  # noqa: E402
from enemy_rigs import RIGS, build  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC_DIR = os.path.join(ROOT, 'public', 'art', 'enemies')
OUT_DIR = os.path.join(SRC_DIR, 'anim')
PREVIEW_DIR = os.path.join(ROOT, 'tools', 'art', 'out', 'enemy-anim')


def strip(imgs):
    w, h = imgs[0].size
    s = Image.new('RGBA', (w * len(imgs), h), (0, 0, 0, 0))
    for i, im in enumerate(imgs):
        s.paste(im, (i * w, 0))
    return s


def edge_alpha(frame):
    a = frame[..., 3]
    return float(max(a[:2].max(), a[-2:].max(), a[:, :2].max(), a[:, -2:].max()))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('ids', nargs='*')
    ap.add_argument('--size', type=int, default=256)
    ap.add_argument('--preview', action='store_true')
    ap.add_argument('--preview-size', type=int, default=256)
    args = ap.parse_args()

    ids = args.ids or sorted(RIGS)
    missing = [i for i in ids if i not in RIGS]
    if missing:
        sys.exit(f'no rig for: {missing}')
    os.makedirs(OUT_DIR, exist_ok=True)
    man_path = os.path.join(OUT_DIR, 'anim.json')
    manifest = json.load(open(man_path, encoding='utf-8')) if os.path.exists(man_path) else {}
    manifest.update({'frameSize': args.size, 'layout': 'horizontal-strip', 'facing': 'north'})
    mons = manifest.setdefault('monsters', {})
    if args.preview:
        os.makedirs(PREVIEW_DIR, exist_ok=True)

    for id_ in ids:
        t0 = time.time()
        r = build(id_, os.path.join(SRC_DIR, id_ + '.png'))
        walk, atk = frames(r, 'walk'), frames(r, 'attack')
        clip = max(edge_alpha(f) for f in walk + atk)
        wi = [to_image(f, args.size) for f in walk]
        ai = [to_image(f, args.size) for f in atk]
        strip(wi).save(os.path.join(OUT_DIR, f'{id_}-walk.png'), optimize=True)
        strip(ai).save(os.path.join(OUT_DIR, f'{id_}-attack.png'), optimize=True)
        hit = int(round(r.hit * r.n_attack))
        mons[id_] = {
            'walk': {'file': f'{id_}-walk.png', 'frames': r.n_walk, 'fps': round(r.n_walk / (1.0 if r.n_walk <= 8 else 1.4), 2)},
            'attack': {'file': f'{id_}-attack.png', 'frames': r.n_attack, 'hitFrame': hit},
        }
        if args.preview:
            ps = args.preview_size
            pw = [to_image(f, ps) for f in walk]
            pa = [to_image(f, ps) for f in atk]
            seq = pw + pw + pa
            bg = []
            for im in seq:
                b = Image.new('RGBA', im.size, (52, 72, 58, 255))
                b.alpha_composite(im)
                bg.append(b.convert('RGB'))
            durs = [110] * (2 * len(pw)) + [90] * len(pa)
            bg[0].save(os.path.join(PREVIEW_DIR, f'{id_}.webp'), save_all=True, append_images=bg[1:],
                       duration=durs, loop=0, quality=85)
            cols = 6
            rw, ra = -(-len(pw) // cols), -(-len(pa) // cols)
            sheet = Image.new('RGBA', (ps * cols, ps * (rw + ra) + 8), (52, 72, 58, 255))
            for i, im in enumerate(pw):
                sheet.alpha_composite(im, ((i % cols) * ps, (i // cols) * ps))
            for i, im in enumerate(pa):
                sheet.alpha_composite(im, ((i % cols) * ps, (rw + i // cols) * ps + 8))
            sheet.paste((200, 170, 90, 255), (0, rw * ps, ps * cols, rw * ps + 8))
            sheet.convert('RGB').save(os.path.join(PREVIEW_DIR, f'{id_}-sheet.jpg'), quality=88)
        warn = f'  EDGE alpha {clip:.2f}!' if clip > 0.02 else ''
        print(f'{id_:16s} walk {r.n_walk:2d}  attack {r.n_attack:2d} (hit {hit})  {time.time() - t0:5.1f}s{warn}', flush=True)

    manifest['monsters'] = dict(sorted(mons.items()))
    with open(man_path, 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write('\n')
    if args.preview:
        write_viewer(manifest)


VIEWER = """<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Enemy animations</title>
<style>
:root{--bg:#1d2a24;--card:#2b3c33;--fg:#e9e2cf;--mut:#a9b5a6;--acc:#d6b36b}
body{margin:0;background:var(--bg);color:var(--fg);font:14px system-ui,sans-serif}
header{position:sticky;top:0;background:#16211c;padding:10px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;z-index:2}
header b{color:var(--acc)} label{color:var(--mut)}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:12px;padding:16px}
.card{background:var(--card);border-radius:8px;padding:8px}
.card h3{margin:0 0 6px;font-size:14px;color:var(--acc)} .card small{color:var(--mut)}
.row{display:flex;gap:8px} canvas{background:#3f5a47;border-radius:6px;image-rendering:auto}
</style></head><body>
<header><b>Friends Defense — анимации врагов</b>
<label>Размер <input id=sz type=range min=40 max=256 value=150></label>
<label>Скорость <input id=sp type=range min=0.25 max=2 step=0.05 value=1></label>
<label><input id=rot type=checkbox> поворот по направлению</label>
<label><input id=mv type=checkbox checked> движение</label></header><main id=m></main>
<script>
const M=__MANIFEST__, BASE='__BASE__';
const cards=[];
for(const [id,a] of Object.entries(M.monsters)){
  const c=document.createElement('div');c.className='card';
  c.innerHTML=`<h3>${id}</h3><div class=row><div><small>walk ${a.walk.frames}f</small><br><canvas></canvas></div><div><small>attack ${a.attack.frames}f · hit ${a.attack.hitFrame}</small><br><canvas></canvas></div></div>`;
  document.getElementById('m').append(c);
  const [cw,ca]=c.querySelectorAll('canvas');
  const iw=new Image(),ia=new Image();iw.src=BASE+a.walk.file;ia.src=BASE+a.attack.file;
  cards.push({a,cw,ca,iw,ia,seed:Math.random()*6});
}
const sz=document.getElementById('sz'),sp=document.getElementById('sp'),rot=document.getElementById('rot'),mv=document.getElementById('mv');
function draw(cv,img,n,f,s,dx,ang,flash){
  const W=s*1.5;cv.width=W;cv.height=W;const x=cv.getContext('2d');x.clearRect(0,0,W,W);
  if(!img.complete||!img.naturalWidth)return;const fs=img.naturalHeight;
  x.save();x.translate(W/2+dx,W/2);x.rotate(ang);x.drawImage(img,f*fs,0,fs,fs,-s/2,-s/2,s,s);x.restore();
  if(flash){x.fillStyle='rgba(255,220,120,.9)';x.beginPath();x.arc(W/2,W*0.12,5,0,7);x.fill();}
}
let t0=performance.now();
function tick(now){
  const t=(now-t0)/1000*sp.value,s=+sz.value;
  for(const c of cards){
    const w=c.a.walk,k=c.a.attack;
    const fw=Math.floor(t*w.fps)%w.frames;
    const ang=rot.checked?Math.sin(t*0.7+c.seed)*0.9:0;
    const dx=mv.checked?Math.sin(t*0.9+c.seed)*s*0.12:0;
    draw(c.cw,c.iw,w.frames,fw,s,dx,ang,false);
    const cyc=1.2+k.frames/10, ta=(t%cyc), fa=Math.min(k.frames-1,Math.floor(ta/1.0*k.frames));
    const f2=ta<1?fa:0;
    draw(c.ca,c.ia,k.frames,f2,s,0,0,ta<1&&f2===k.hitFrame);
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
</script></body></html>
"""


def write_viewer(manifest):
    base = os.path.relpath(OUT_DIR, PREVIEW_DIR).replace(os.sep, '/') + '/'
    html = VIEWER.replace('__MANIFEST__', json.dumps(manifest, ensure_ascii=False)).replace('__BASE__', base)
    with open(os.path.join(PREVIEW_DIR, 'index.html'), 'w', encoding='utf-8') as fh:
        fh.write(html)


if __name__ == '__main__':
    main()
