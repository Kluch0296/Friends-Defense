"""Sprite-warp animation engine for Friends Defense enemies.

One static top-down sprite (1024x1024, facing north) becomes walk / attack frames by
deforming it with a small "skeleton":

* bones  - soft-masked regions with an affine pose (rotate / scale / move about a pivot),
           optionally parented; blended like linear-blend skinning, later bones win.
* ops    - non-rigid displacement inside a mask: travelling waves (cloth, tails),
           swirl (mist), radial wobble (slime).
* glows  - colour-keyed regions whose brightness pulses (embers, runes, eyes).
* global - a whole-sprite affine (bob, sway, lunge, squash) applied last.

The forward displacement field is inverted by fixed-point iteration and the sprite is
resampled with premultiplied alpha. Rig coordinates are always given in source-sprite
pixels (1024 space); the engine works internally at WORK resolution.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

SRC = 1024
WORK = 512
K = WORK / SRC
GRID = 256
STEP = WORK / GRID
TAU = 2 * math.pi


# ---------------------------------------------------------------- timing helpers
def S(t, ph=0.0, f=1.0):
    return math.sin(TAU * (f * t + ph))


def C(t, ph=0.0, f=1.0):
    return math.cos(TAU * (f * t + ph))


def ss(x):
    x = min(max(x, 0.0), 1.0)
    return x * x * (3 - 2 * x)


def pos(x):
    return max(0.0, x)


def windup(t, a=0.36, b=0.48):
    """0 -> 1 during anticipation [0,a], snaps back to 0 by b."""
    if t <= a:
        return ss(t / a)
    if t <= b:
        return 1 - ss((t - a) / (b - a))
    return 0.0


def strike(t, a=0.36, b=0.48, hold=0.6):
    """0 until a, fast rise to 1 at b, holds, eases back to 0 at t=1."""
    if t <= a:
        return 0.0
    if t <= b:
        return ss((t - a) / (b - a))
    if t <= hold:
        return 1.0
    return 1 - ss((t - hold) / (1 - hold))


def bump(t, c, w):
    """Smooth bump centred at c, half-width w."""
    d = abs(t - c) / w
    return 0.0 if d >= 1 else 0.5 * (1 + math.cos(math.pi * d))


def ring(t, t0, freq=3.0, decay=6.0):
    """Damped oscillation that starts at t0 (impact shake / jiggle)."""
    if t < t0:
        return 0.0
    u = t - t0
    return math.exp(-decay * u) * math.sin(TAU * freq * u)


def noise(t, seed, f=4):
    """Cheap smooth periodic pseudo-noise in [-1,1]."""
    r = np.random.default_rng(seed)
    a = r.uniform(0, 1, 3)
    return (math.sin(TAU * (f * t + a[0])) * 0.6 + math.sin(TAU * (2 * f * t + a[1])) * 0.3
            + math.sin(TAU * (3 * f * t + a[2])) * 0.1)


# ---------------------------------------------------------------- masks
class Mask:
    def __init__(self, a):
        self.a = a.astype(np.float32)

    def __or__(self, o):
        return Mask(np.maximum(self.a, o.a))

    def __sub__(self, o):
        return Mask(self.a * (1 - o.a))

    def __and__(self, o):
        return Mask(self.a * o.a)

    def grid(self):
        return self.a.reshape(GRID, int(STEP), GRID, int(STEP)).mean((1, 3))


def _raster(fn, feather):
    im = Image.new('L', (WORK, WORK), 0)
    fn(ImageDraw.Draw(im))
    a = np.asarray(im, np.float32) / 255
    if feather > 0:
        a = ndimage.gaussian_filter(a, feather * K / 2)
    return Mask(a)


def poly(pts, f=16):
    return _raster(lambda d: d.polygon([(x * K, y * K) for x, y in pts], fill=255), f)


def ell(cx, cy, rx, ry, f=16):
    return _raster(lambda d: d.ellipse([(cx - rx) * K, (cy - ry) * K, (cx + rx) * K, (cy + ry) * K], fill=255), f)


def rect(x0, y0, x1, y1, f=16):
    return _raster(lambda d: d.rectangle([x0 * K, y0 * K, x1 * K, y1 * K], fill=255), f)


def mirror(pts):
    return [(SRC - x, y) for x, y in pts]


# ---------------------------------------------------------------- affine helpers
def affine(pivot, rot=0.0, sx=1.0, sy=1.0, tx=0.0, ty=0.0, sc=1.0):
    """Forward 3x3 matrix in WORK pixels. rot in degrees, positive = clockwise on screen."""
    px, py = pivot[0] * K, pivot[1] * K
    a = math.radians(rot)
    c, s = math.cos(a), math.sin(a)
    R = np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
    Sm = np.diag([sx * sc, sy * sc, 1.0])
    T0 = np.array([[1, 0, -px], [0, 1, -py], [0, 0, 1]])
    T1 = np.array([[1, 0, px + tx * K], [0, 1, py + ty * K], [0, 0, 1]])
    return T1 @ R @ Sm @ T0


def apply(M, X, Y):
    return M[0, 0] * X + M[0, 1] * Y + M[0, 2], M[1, 0] * X + M[1, 1] * Y + M[1, 2]


# ---------------------------------------------------------------- rig
@dataclass
class Bone:
    name: str
    mask: Mask
    pivot: tuple
    parent: str | None = None
    crisp: bool = False


@dataclass
class Op:
    name: str
    kind: str
    mask: Mask
    p: dict


@dataclass
class Glow:
    name: str
    mask: np.ndarray
    tint: tuple | None = None


@dataclass
class Rig:
    id: str
    src: np.ndarray  # premultiplied float32 WORK x WORK x 4
    pivot: tuple
    bones: list = field(default_factory=list)
    ops: list = field(default_factory=list)
    glows: list = field(default_factory=list)
    walk: object = None
    attack: object = None
    n_walk: int = 8
    n_attack: int = 10
    hit: float = 0.48  # attack-time of impact

    # -- construction
    def bone(self, name, mask, pivot, parent=None, crisp=False):
        self.bones.append(Bone(name, mask, pivot, parent, crisp))

    def wave(self, name, mask, origin, direction=(0, 1), length=300, span=300, power=1.4):
        dx, dy = direction
        n = math.hypot(dx, dy)
        self.ops.append(Op(name, 'wave', mask, dict(o=origin, d=(dx / n, dy / n), L=length, span=span, pw=power)))

    def swirl(self, name, mask, center, radius):
        self.ops.append(Op(name, 'swirl', mask, dict(c=center, R=radius)))

    def wobble(self, name, mask, center, radius, lobes=5):
        self.ops.append(Op(name, 'wobble', mask, dict(c=center, R=radius, k=lobes)))

    def glow(self, name, key=None, mask=None, tint=None, blur=3):
        """key: (hmin, hmax, smin, vmin) on 0..360 / 0..1 HSV; optional limiting mask."""
        rgb = self.straight[..., :3]
        a = self.src[..., 3]
        m = np.ones(a.shape, np.float32) if key is None else _hsv_key(rgb, *key)
        m = m * (a > 0.05)
        if mask is not None:
            m = m * mask.a
        m = ndimage.gaussian_filter(m.astype(np.float32), blur * K)
        self.glows.append(Glow(name, m, tint))

    @property
    def straight(self):
        a = self.src[..., 3:4]
        return np.where(a > 1e-4, self.src[..., :3] / np.maximum(a, 1e-4), 0)


def _hsv_key(rgb, hmin, hmax, smin, vmin):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    mx = rgb.max(-1)
    mn = rgb.min(-1)
    d = mx - mn + 1e-6
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
    s = d / (mx + 1e-6)
    hk = (h >= hmin) & (h <= hmax) if hmin <= hmax else (h >= hmin) | (h <= hmax)
    return (hk & (s >= smin) & (mx >= vmin)).astype(np.float32)


def load(path):
    im = Image.open(path).convert('RGBA').resize((WORK, WORK), Image.Resampling.LANCZOS)
    a = np.asarray(im, np.float32) / 255
    a[..., :3] *= a[..., 3:4]
    return a


def centroid(src):
    a = src[..., 3]
    ys, xs = np.mgrid[0:WORK, 0:WORK]
    w = a.sum()
    return float((xs * a).sum() / w / K), float((ys * a).sum() / w / K)


# ---------------------------------------------------------------- rendering
_gy, _gx = np.mgrid[0:GRID, 0:GRID].astype(np.float32)
GX = (_gx + 0.5) * STEP - 0.5
GY = (_gy + 0.5) * STEP - 0.5
_fy, _fx = np.mgrid[0:WORK, 0:WORK].astype(np.float32)


def _ops_field(rig, pose):
    dx = np.zeros((GRID, GRID), np.float32)
    dy = np.zeros((GRID, GRID), np.float32)
    X1, Y1 = GX / K, GY / K
    for op in rig.ops:
        pp = pose.get(op.name)
        if not pp:
            continue
        m = op.mask.grid()
        if op.kind == 'wave':
            amp = pp.get('amp', 0.0)
            if amp == 0:
                continue
            ph = pp.get('ph', 0.0)
            (ox, oy), (ux, uy) = op.p['o'], op.p['d']
            s = (X1 - ox) * ux + (Y1 - oy) * uy
            env = np.clip(s / op.p['span'], 0, 1) ** op.p['pw']
            w = amp * K * env * np.sin(TAU * (s / op.p['L'] - ph))
            dx += -uy * w * m
            dy += ux * w * m
        elif op.kind == 'swirl':
            ang = math.radians(pp.get('amp', 0.0))
            cx, cy = op.p['c']
            vx, vy = X1 - cx, Y1 - cy
            r = np.hypot(vx, vy)
            a = ang * np.clip(r / op.p['R'], 0, 1)
            c, s = np.cos(a), np.sin(a)
            dx += ((c * vx - s * vy) - vx) * K * m
            dy += ((s * vx + c * vy) - vy) * K * m
        elif op.kind == 'wobble':
            amp, ph = pp.get('amp', 0.0), pp.get('ph', 0.0)
            cx, cy = op.p['c']
            vx, vy = X1 - cx, Y1 - cy
            r = np.hypot(vx, vy) + 1e-3
            th = np.arctan2(vy, vx)
            w = amp * K * np.sin(op.p['k'] * th + TAU * ph) * np.clip(r / op.p['R'], 0, 1) ** 2
            dx += vx / r * w * m
            dy += vy / r * w * m
    return dx, dy


def _bone_mats(rig, pose):
    mats = {}
    for b in rig.bones:
        local = affine(b.pivot, **pose.get(b.name, {}))
        mats[b.name] = (mats[b.parent] if b.parent else np.eye(3)) @ local
    return mats


def _invert(Dx, Dy, Ginv, iters=10):
    """Solve q + D(q) = Ginv p on the grid; returns q (in WORK px) at full resolution."""
    ux, uy = apply(Ginv, GX, GY)
    qx, qy = ux.copy(), uy.copy()
    for i in range(iters):
        ix, iy = (qx + 0.5) / STEP - 0.5, (qy + 0.5) / STEP - 0.5
        dx = ndimage.map_coordinates(Dx, [iy, ix], order=1, mode='nearest')
        dy = ndimage.map_coordinates(Dy, [iy, ix], order=1, mode='nearest')
        nx, ny = ux - dx, uy - dy
        k = 1.0 if i < 4 else 0.6  # damp later iterations against oscillation in folds
        qx, qy = qx + k * (nx - qx), qy + k * (ny - qy)
    ix, iy = (_fx + 0.5) / STEP - 0.5, (_fy + 0.5) / STEP - 0.5
    Qx = ndimage.map_coordinates(qx, [iy, ix], order=1, mode='nearest')
    Qy = ndimage.map_coordinates(qy, [iy, ix], order=1, mode='nearest')
    return Qx, Qy


def _sample(img, Qx, Qy):
    out = np.empty_like(img)
    for c in range(4):
        out[..., c] = ndimage.map_coordinates(img[..., c], [Qy, Qx], order=1, mode='constant', cval=0.0)
    return out


def render(rig: Rig, pose: dict) -> np.ndarray:
    """Return premultiplied WORK x WORK x 4 frame for a pose dict."""
    img = rig.src.copy()
    for g in rig.glows:
        v = pose.get(g.name, 0.0)
        if v:
            gain = (1 + v * g.mask)[..., None]
            img[..., :3] = np.minimum(img[..., :3] * gain, img[..., 3:4])
    mats = _bone_mats(rig, pose)
    G = affine(pose.get('_pivot', rig.pivot), **pose.get('g', {}))
    Ginv = np.linalg.inv(G)
    ox, oy = _ops_field(rig, pose)

    # blended bone displacement, later bones override earlier ones
    weights = []
    for b in rig.bones:
        m = b.mask.grid()
        weights = [(n, w * (1 - m)) for n, w in weights]
        weights.append((b.name, m))
    Dx, Dy = ox.copy(), oy.copy()
    for n, w in weights:
        fx, fy = apply(mats[n], GX, GY)
        Dx += w * (fx - GX)
        Dy += w * (fy - GY)
    crisp = [(b, np.clip((b.mask.a - 0.35) / 0.3, 0, 1)) for b in rig.bones if b.crisp]
    base = img
    for b, cm in crisp:  # crisp parts are cut out of the base so no ghost stays behind
        base = base * (1 - cm[..., None])
    out = _sample(base, *_invert(Dx, Dy, Ginv))

    # crisp parts: rigid copy laid over the warped base
    for b, cm in crisp:
        part = img * cm[..., None]
        fx, fy = apply(mats[b.name], GX, GY)
        Qx, Qy = _invert(ox + fx - GX, oy + fy - GY, Ginv)
        p = _sample(part, Qx, Qy)
        out = p + out * (1 - p[..., 3:4])
    return np.clip(out, 0, 1)


def to_image(frame, size):
    u8 = (np.clip(frame, 0, 1) * 255 + 0.5).astype(np.uint8)
    im = Image.frombytes('RGBa', (WORK, WORK), u8.tobytes())
    if size != WORK:
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return im.convert('RGBA')


def frames(rig: Rig, which: str):
    n = rig.n_walk if which == 'walk' else rig.n_attack
    fn = rig.walk if which == 'walk' else rig.attack
    out = []
    for i in range(n):
        pose = {}
        fn(i / n, pose)
        out.append(render(rig, pose))
    return out
