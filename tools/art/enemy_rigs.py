"""Per-monster rigs: which parts move and how, for the walk loop and the attack.

Coordinates are source-sprite pixels (1024x1024, creature faces north / up).
Angles: degrees, positive = clockwise on screen. ty < 0 = forward (towards the target).
t runs over [0, 1); walk loops, attack starts and ends at the neutral pose.
"""
from __future__ import annotations

from anim_engine import (C, S, Rig, bump, ell, mirror, noise, poly, pos, rect, ring, ss,
                         strike, windup)

RIGS = {}


def rig(id_, n_walk=8, n_attack=10, hit=0.48):
    def deco(fn):
        RIGS[id_] = dict(build=fn, n_walk=n_walk, n_attack=n_attack, hit=hit)
        return fn
    return deco


BOSS = dict(n_walk=12, n_attack=12)


# ---------------------------------------------------------------- shared pieces
def biped_feet(r, left, right, f=14):
    r.bone('footL', ell(*left, f=f), left[:2])
    r.bone('footR', ell(*right, f=f), right[:2])


def step_feet(p, t, amp=16):
    p['footL'] = dict(ty=-amp * S(t))
    p['footR'] = dict(ty=amp * S(t))


def insect_legs(r, legs, f=12):
    """legs: [(x_out, y0, x_in, y1)] for the LEFT side, front to back; right side mirrored.
    Bones L0.., R0..; pivot on the inner edge of each band."""
    for i, (x0, y0, x1, y1) in enumerate(legs):
        r.bone(f'L{i}', rect(x0, y0, x1, y1, f=f), (x1, (y0 + y1) / 2))
        r.bone(f'R{i}', rect(1024 - x1, y0, 1024 - x0, y1, f=f), (1024 - x1, (y0 + y1) / 2))


def tripod(p, t, n, amp=9):
    """Alternating tripod gait: L0 R1 L2 swing together, R0 L1 R2 opposite."""
    for i in range(n):
        p[f'L{i}'] = dict(rot=amp * S(t, 0.0 if i % 2 == 0 else 0.5))   # clockwise = left tip forward
        p[f'R{i}'] = dict(rot=-amp * S(t, 0.5 if i % 2 == 0 else 0.0))  # counter-clockwise = right tip forward


def lunge(t, back=15, fwd=-45):
    return back * windup(t) + fwd * strike(t)


# ================================================================ РЯДОВЫЕ
@rig('stone-beetle')
def _(r: Rig):
    insect_legs(r, [(250, 330, 345, 450), (240, 480, 340, 610), (250, 640, 350, 800)])
    r.bone('head', poly([(395, 118), (630, 118), (640, 330), (385, 330)], f=18), (512, 360))
    r.glow('rune', key=(160, 210, 0.25, 0.45), mask=poly([(380, 118), (650, 118), (650, 360), (380, 360)], f=8))

    def walk(t, p):
        tripod(p, t, 3, amp=11)
        p['g'] = dict(rot=1.6 * S(t, f=2), sc=1 + 0.012 * C(t, f=2))
        p['head'] = dict(rot=2 * S(t))
        p['rune'] = 0.25 + 0.25 * S(t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['head'] = dict(ty=22 * w - 30 * s, rot=6 * ring(t, 0.5, 2.5, 5), sc=1 - 0.04 * w + 0.05 * s)
        p['g'] = dict(ty=lunge(t, 18, -45), sy=1 - 0.04 * w + 0.03 * s)
        tripod(p, t * 0.5, 3, amp=6)
        p['rune'] = 0.3 + 0.9 * s
    r.walk, r.attack = walk, attack


@rig('bog-slime')
def _(r: Rig):
    r.bone('tip', poly([(410, 120), (610, 120), (640, 300), (390, 300)], f=40), (512, 330))
    r.wobble('wob', rect(100, 100, 924, 924, f=0), (512, 540), 380, lobes=5)
    r.glow('bub', key=(45, 75, 0.45, 0.55))

    def walk(t, p):
        s = S(t)
        p['_pivot'] = (512, 560)
        p['g'] = dict(sy=1 + 0.07 * s, sx=1 - 0.06 * s, ty=-12 * pos(s))
        p['tip'] = dict(rot=9 * S(t, 0.2), sy=1 + 0.08 * S(t, 0.15))
        p['wob'] = dict(amp=14, ph=t)
        p['bub'] = 0.15 + 0.15 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        j = ring(t, 0.6, 3, 5)
        p['_pivot'] = (512, 330)
        p['g'] = dict(sy=1 - 0.17 * w + 0.15 * s + 0.06 * j, sx=1 + 0.13 * w - 0.1 * s - 0.05 * j, ty=lunge(t, 18, -48))
        p['tip'] = dict(rot=-6 * w + 10 * j, sy=1 + 0.2 * s)
        p['wob'] = dict(amp=10 + 18 * s, ph=t * 2)
        p['bub'] = 0.4 * s
    r.walk, r.attack = walk, attack


@rig('spitter')
def _(r: Rig):
    r.bone('sac', ell(512, 330, 125, 95, f=30), (512, 330))
    r.bone('head', poly([(425, 118), (600, 118), (590, 255), (435, 255)], f=22), (512, 265))
    r.bone('legL', rect(420, 590, 490, 710, f=14), (480, 600))
    r.bone('legR', rect(534, 590, 604, 710, f=14), (544, 600))
    r.wave('tail', rect(470, 690, 555, 910, f=14), (512, 700), (0, 1), length=320, span=200)

    def walk(t, p):
        p['g'] = dict(rot=3 * S(t), sc=1 + 0.01 * S(t, f=2))
        p['sac'] = dict(sc=1 + 0.07 * S(t, f=2))
        p['head'] = dict(rot=5 * S(t, 0.2))
        p['legL'] = dict(ty=-16 * S(t))
        p['legR'] = dict(ty=16 * S(t))
        p['tail'] = dict(amp=22, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['sac'] = dict(sc=1 + 0.3 * w - 0.15 * s)
        p['head'] = dict(ty=22 * w - 45 * s, sc=1 - 0.05 * w + 0.18 * s)
        p['g'] = dict(ty=lunge(t, 12, -18), rot=2 * ring(t, 0.5, 3, 6))
        p['tail'] = dict(amp=10 + 25 * w, ph=t)
    r.walk, r.attack = walk, attack


@rig('shieldbearer')
def _(r: Rig):
    r.bone('shield', ell(512, 590, 315, 295, f=24), (512, 590))
    biped_feet(r, (400, 880, 55, 34), (625, 880, 55, 34))
    r.bone('head', poly([(430, 118), (600, 118), (600, 300), (430, 300)], f=20), (512, 320))

    def walk(t, p):
        step_feet(p, t, 15)
        p['shield'] = dict(tx=10 * S(t), rot=2 * S(t))
        p['head'] = dict(tx=-4 * S(t))
        p['g'] = dict(ty=-5 * S(t, 0.25, f=2), sc=1 + 0.01 * S(t, 0.25, f=2))

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['shield'] = dict(ty=24 * w - 50 * s, sc=1 - 0.03 * w + 0.05 * s, rot=-3 * w)
        p['head'] = dict(ty=8 * w - 10 * s)
        p['footL'] = dict(ty=10 * w - 20 * s)
        p['g'] = dict(ty=lunge(t, 10, -25), rot=2 * ring(t, 0.5, 3, 6))
    r.walk, r.attack = walk, attack


@rig('wolf-rider')
def _(r: Rig):
    r.bone('legFL', rect(390, 280, 455, 390, f=12), (450, 335))
    r.bone('legFR', rect(569, 280, 634, 390, f=12), (574, 335))
    r.bone('legBL', rect(390, 610, 455, 720, f=12), (450, 665))
    r.bone('legBR', rect(569, 610, 634, 720, f=12), (574, 665))
    r.bone('rider', ell(512, 520, 105, 125, f=26), (512, 520))
    r.bone('spear', rect(492, 118, 534, 470, f=6), (512, 460), crisp=True)
    r.wave('tail', rect(430, 690, 595, 910, f=16), (512, 690), (0, 1), length=340, span=220)

    def walk(t, p):
        s = S(t)
        p['_pivot'] = (512, 500)
        p['g'] = dict(sy=1 + 0.06 * s, sx=1 - 0.025 * s)
        p['legFL'] = p['legFR'] = dict(ty=-22 * s)
        p['legBL'] = p['legBR'] = dict(ty=22 * s)
        p['rider'] = dict(sc=1 + 0.035 * S(t, 0.25), ty=-6 * S(t, 0.25))
        p['spear'] = dict(ty=-6 * S(t, 0.25), rot=1.5 * S(t, 0.1))
        p['tail'] = dict(amp=26, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['_pivot'] = (512, 500)
        p['g'] = dict(ty=lunge(t, 15, -30), sy=1 - 0.03 * w + 0.06 * s)
        p['rider'] = dict(ty=12 * w - 22 * s, sc=1 + 0.04 * s)
        p['spear'] = dict(ty=28 * w - 45 * s)
        p['legFL'] = p['legFR'] = dict(ty=10 * w - 25 * s)
        p['legBL'] = p['legBR'] = dict(ty=-10 * w + 18 * s)
        p['tail'] = dict(amp=15 + 20 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


@rig('sapper')
def _(r: Rig):
    r.bone('arms', poly([(425, 118), (600, 118), (605, 360), (420, 360)], f=22), (512, 390))
    r.bone('keg', ell(512, 565, 138, 145, f=22), (512, 565))
    r.wave('tail', rect(465, 700, 560, 910, f=14), (512, 700), (0, 1), length=300, span=200)
    r.glow('wick', key=(30, 65, 0.15, 0.8), mask=rect(440, 118, 590, 220, f=8))

    def walk(t, p):
        b = S(t, f=2)
        p['g'] = dict(rot=4 * S(t), ty=-6 * pos(b))
        p['keg'] = dict(sc=1 + 0.045 * pos(S(t, 0.1, f=2)), ty=-10 * pos(S(t, 0.1, f=2)), rot=3 * S(t))
        p['arms'] = dict(ty=9 * S(t, 0.25, f=2), rot=-3 * S(t))
        p['tail'] = dict(amp=26, ph=2 * t)
        p['wick'] = 0.4 + 0.4 * noise(t, 7)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['arms'] = dict(ty=30 * w - 60 * s, sc=1 - 0.05 * w + 0.1 * s)
        p['keg'] = dict(ty=-12 * s, sc=1 + 0.04 * s)
        p['g'] = dict(ty=lunge(t, 12, -28), rot=3 * ring(t, 0.5, 3, 6))
        p['tail'] = dict(amp=20 + 15 * s, ph=2 * t)
        p['wick'] = 0.5 + 0.8 * s
    r.walk, r.attack = walk, attack


@rig('ember-imp')
def _(r: Rig):
    r.bone('armL', rect(290, 420, 410, 590, f=18), (420, 440))
    r.bone('armR', rect(614, 420, 734, 590, f=18), (604, 440))
    r.bone('head', poly([(390, 140), (635, 140), (630, 335), (395, 335)], f=22), (512, 350))
    r.wave('tail', rect(420, 610, 610, 910, f=16), (512, 615), (0, 1), length=340, span=280)
    r.glow('heat', key=(5, 45, 0.55, 0.5))

    def walk(t, p):
        h = pos(S(t, f=2))
        p['g'] = dict(sc=1 + 0.045 * h, ty=-12 * h, rot=4 * S(t))
        p['head'] = dict(rot=3 * S(t, f=4))
        p['armL'] = dict(ty=-14 * S(t))
        p['armR'] = dict(ty=14 * S(t))
        p['tail'] = dict(amp=38, ph=t)
        p['heat'] = 0.35 + 0.35 * noise(t, 3)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['g'] = dict(ty=lunge(t, 15, -42), sc=1 - 0.05 * w + 0.05 * s)
        p['armL'] = dict(ty=22 * w - 60 * s, tx=18 * s, rot=-10 * w + 14 * s)
        p['armR'] = dict(ty=22 * w - 60 * s, tx=-18 * s, rot=10 * w - 14 * s)
        p['head'] = dict(ty=8 * w - 12 * s)
        p['tail'] = dict(amp=20 + 40 * w, ph=t * 2)
        p['heat'] = 0.3 + 1.1 * s
    r.walk, r.attack = walk, attack


@rig('wraith')
def _(r: Rig):
    r.bone('armL', poly([(260, 300), (410, 300), (410, 640), (260, 640)], f=30), (410, 320))
    r.bone('armR', poly(mirror([(260, 300), (410, 300), (410, 640), (260, 640)]), f=30), (614, 320))
    r.bone('hood', poly([(420, 118), (605, 118), (605, 285), (420, 285)], f=24), (512, 300))
    r.wave('hem', rect(250, 480, 780, 920, f=30), (512, 480), (0, 1), length=280, span=400)
    r.glow('eyes', key=(150, 200, 0.35, 0.82), mask=rect(440, 150, 590, 230, f=6), tint=None)

    def walk(t, p):
        p['g'] = dict(ty=10 * S(t), sc=1 + 0.02 * S(t, 0.25))
        p['armL'] = dict(rot=-4 * S(t, 0.2))
        p['armR'] = dict(rot=4 * S(t, 0.2))
        p['hood'] = dict(rot=2 * S(t, 0.1))
        p['hem'] = dict(amp=24, ph=t)
        p['eyes'] = 0.4 + 0.4 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['g'] = dict(ty=lunge(t, 20, -50), sc=1 - 0.05 * w, sy=1 + 0.1 * s)
        p['armL'] = dict(rot=-12 * w + 10 * s, ty=-25 * s)
        p['armR'] = dict(rot=12 * w - 10 * s, ty=-25 * s)
        p['hem'] = dict(amp=24 + 25 * s, ph=t * 2)
        p['eyes'] = 0.5 + 1.5 * s
    r.walk, r.attack = walk, attack


@rig('berserker')
def _(r: Rig):
    L = [(228, 118), (425, 118), (425, 285), (390, 305), (390, 470), (335, 565), (240, 545), (228, 400)]
    r.bone('armL', poly(L, f=26), (345, 525))
    r.bone('armR', poly(mirror(L), f=26), (679, 525))
    biped_feet(r, (400, 830, 58, 45), (625, 830, 58, 45))

    def walk(t, p):
        step_feet(p, t, 18)
        p['g'] = dict(rot=3 * S(t), sc=1 + 0.012 * S(t, 0.25, f=2))
        p['armL'] = dict(rot=5 * S(t), sc=1 + 0.05 * S(t, 0.25))
        p['armR'] = dict(rot=5 * S(t), sc=1 - 0.05 * S(t, 0.25))

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['armL'] = dict(rot=-14 * w + 15 * s, ty=26 * w - 45 * s, sc=1 + 0.08 * w - 0.08 * s)
        p['armR'] = dict(rot=14 * w - 15 * s, ty=26 * w - 45 * s, sc=1 + 0.08 * w - 0.08 * s)
        p['g'] = dict(ty=lunge(t, 15, -35), sy=1 + 0.03 * w - 0.03 * s)
        p['footL'] = dict(ty=-18 * s)
    r.walk, r.attack = walk, attack


# ================================================================ СТАЙНЫЕ
@rig('gnat-swarm')
def _(r: Rig):
    gn = [(512, 290, 105, 165), (372, 505, 125, 180), (652, 505, 125, 180), (512, 725, 135, 180)]
    for i, (x, y, rx, ry) in enumerate(gn):
        r.bone(f'g{i}', ell(x, y, rx, ry, f=14), (x, y))

    def walk(t, p):
        for i in range(4):
            ph = i * 0.27
            p[f'g{i}'] = dict(tx=10 * noise(t, 11 + i, f=2), ty=10 * noise(t, 21 + i, f=2),
                              rot=6 * noise(t, 31 + i, f=2), sx=1 + 0.07 * S(t, ph, f=4))
        p['g'] = dict(tx=12 * S(t), rot=3 * S(t, 0.3))

    def attack(t, p):
        for i in range(4):
            c = 0.42 + 0.07 * (3 - i)
            d = bump(t, c, 0.2)
            p[f'g{i}'] = dict(ty=14 * windup(t) - 70 * d, tx=4 * noise(t, 40 + i, f=3),
                              sx=1 + 0.07 * S(t, i * 0.3, f=4), rot=4 * noise(t, 50 + i, f=2))
        p['g'] = dict(ty=-15 * strike(t))
    r.walk, r.attack = walk, attack


@rig('slimeling')
def _(r: Rig):
    r.bone('tip', poly([(425, 118), (600, 118), (630, 330), (395, 330)], f=40), (512, 400))
    r.wobble('wob', rect(100, 300, 924, 924, f=0), (500, 640), 270, lobes=4)
    r.glow('bub', key=(45, 75, 0.45, 0.55))

    def walk(t, p):
        s = S(t, f=2)
        p['_pivot'] = (500, 640)
        p['g'] = dict(sy=1 + 0.07 * s, sx=1 - 0.06 * s, ty=-10 * pos(s))
        p['tip'] = dict(rot=10 * S(t, 0.2), sy=1 + 0.06 * S(t, 0.1, f=2))
        p['wob'] = dict(amp=10, ph=t)
        p['bub'] = 0.2 + 0.2 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        j = ring(t, 0.6, 3, 5)
        p['_pivot'] = (500, 330)
        p['g'] = dict(sy=1 - 0.17 * w + 0.15 * s + 0.06 * j, sx=1 + 0.13 * w - 0.1 * s - 0.05 * j, ty=lunge(t, 16, -45))
        p['tip'] = dict(rot=12 * j, sy=1 + 0.15 * s)
        p['wob'] = dict(amp=8 + 12 * s, ph=t * 2)
        p['bub'] = 0.4 * s
    r.walk, r.attack = walk, attack


# ================================================================ ТЯЖЁЛЫЕ
@rig('moss-troll')
def _(r: Rig):
    L = [(140, 430), (345, 415), (350, 890), (140, 890)]
    r.bone('armL', poly(L, f=34), (335, 450))
    r.bone('armR', poly(mirror(L), f=34), (689, 450))
    r.bone('head', poly([(415, 118), (610, 118), (610, 265), (415, 265)], f=24), (512, 290))
    r.wave('fringe', rect(380, 680, 650, 860, f=20), (512, 680), (0, 1), length=260, span=180)

    def walk(t, p):
        p['g'] = dict(rot=3 * S(t), sc=1 + 0.012 * S(t, 0.25, f=2), ty=-5 * S(t, 0.25, f=2))
        p['armL'] = dict(ty=-22 * S(t), rot=-3 * S(t))
        p['armR'] = dict(ty=22 * S(t), rot=-3 * S(t))
        p['head'] = dict(rot=-2 * S(t, 0.1))
        p['fringe'] = dict(amp=8, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['armL'] = dict(ty=22 * w - 60 * s, sc=1 + 0.12 * w - 0.03 * s, rot=-8 * s)
        p['armR'] = dict(ty=22 * w - 60 * s, sc=1 + 0.12 * w - 0.03 * s, rot=8 * s)
        p['head'] = dict(ty=10 * w - 15 * s)
        p['g'] = dict(ty=lunge(t, 15, -30), tx=6 * ring(t, 0.5, 4, 6))
        p['fringe'] = dict(amp=8 + 10 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


@rig('bone-knight')
def _(r: Rig):
    r.bone('shield', poly([(185, 370), (335, 370), (345, 790), (185, 790)], f=22), (335, 580))
    r.bone('sword', poly([(705, 110), (825, 110), (830, 505), (700, 505)], f=10), (760, 470), crisp=True)
    biped_feet(r, (445, 860, 55, 38), (595, 860, 55, 38))
    r.glow('visor', key=(160, 205, 0.35, 0.6), mask=rect(420, 280, 620, 380, f=6))

    def walk(t, p):
        step_feet(p, t, 14)
        p['g'] = dict(rot=2 * S(t), sc=1 + 0.01 * S(t, 0.25, f=2))
        p['sword'] = dict(rot=5 * S(t, 0.1))
        p['shield'] = dict(ty=8 * S(t), rot=-1.5 * S(t))
        p['visor'] = 0.4 + 0.5 * noise(t, 5, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['sword'] = dict(rot=24 * w - 55 * s, ty=10 * w - 20 * s)
        p['shield'] = dict(ty=-20 * s, tx=10 * s)
        p['g'] = dict(ty=lunge(t, 12, -35), rot=5 * w - 7 * s)
        p['visor'] = 0.4 + 1.0 * s
    r.walk, r.attack = walk, attack


@rig('earth-golem')
def _(r: Rig):
    L = [(118, 215), (330, 215), (340, 480), (118, 480)]
    r.bone('armL', poly(L, f=30), (330, 360))
    r.bone('armR', poly(mirror(L), f=30), (694, 360))
    r.bone('legL', rect(245, 640, 440, 905, f=24), (345, 680))
    r.bone('legR', rect(584, 640, 779, 905, f=24), (679, 680))
    r.glow('rune', key=(150, 210, 0.3, 0.45), mask=rect(400, 450, 620, 640, f=6))

    def walk(t, p):
        hop = (1 - C(t, f=2)) / 2
        p['g'] = dict(rot=1.5 * S(t), sc=1 + 0.02 * hop, ty=-8 * hop)
        p['legL'] = dict(ty=-20 * S(t))
        p['legR'] = dict(ty=20 * S(t))
        p['armL'] = dict(ty=14 * S(t))
        p['armR'] = dict(ty=-14 * S(t))
        p['rune'] = 0.3 + 0.3 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['armL'] = dict(ty=28 * w - 60 * s, sc=1 + 0.12 * w - 0.04 * s, rot=8 * s)
        p['armR'] = dict(ty=28 * w - 60 * s, sc=1 + 0.12 * w - 0.04 * s, rot=-8 * s)
        p['g'] = dict(ty=lunge(t, 12, -28), tx=8 * ring(t, 0.5, 4, 6))
        p['rune'] = 0.3 + 1.2 * s
    r.walk, r.attack = walk, attack


@rig('ram')
def _(r: Rig):
    r.bone('pushL', rect(230, 420, 345, 730, f=18), (300, 575))
    r.bone('pushR', rect(679, 420, 794, 730, f=18), (724, 575))
    r.bone('head', poly([(440, 118), (590, 118), (590, 300), (440, 300)], f=24), (512, 300))
    r.wave('rags', rect(330, 840, 700, 940, f=14), (512, 840), (0, 1), length=200, span=90)

    def walk(t, p):
        push = (1 - C(t, f=2)) / 2
        p['g'] = dict(rot=1.5 * S(t), ty=-6 * push)
        p['pushL'] = dict(ty=-15 * S(t))
        p['pushR'] = dict(ty=15 * S(t))
        p['head'] = dict(ty=-12 * push)
        p['rags'] = dict(amp=8, ph=t * 2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['g'] = dict(ty=lunge(t, 35, -45), tx=8 * ring(t, 0.5, 4, 6), rot=1.5 * ring(t, 0.5, 3, 6))
        p['head'] = dict(ty=18 * w - 55 * s)
        p['pushL'] = p['pushR'] = dict(ty=12 * w - 15 * s)
        p['rags'] = dict(amp=8 + 10 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


# ================================================================ ПОДДЕРЖКА
@rig('drummer')
def _(r: Rig):
    L = [(170, 195), (385, 195), (385, 330), (335, 420), (335, 570), (170, 570)]
    r.bone('drum', ell(512, 310, 192, 172, f=16), (512, 310))
    r.bone('malL', poly(L, f=24), (265, 560))
    r.bone('malR', poly(mirror(L), f=24), (759, 560))

    def walk(t, p):
        bl, br = pos(S(t)), pos(S(t, 0.5))
        hit = bump(t % 0.5, 0.0, 0.12) + bump(t % 0.5, 0.5, 0.12)
        p['malL'] = dict(sc=1 + 0.08 * bl, rot=-8 * bl, ty=10 * bl)
        p['malR'] = dict(sc=1 + 0.08 * br, rot=8 * br, ty=10 * br)
        p['drum'] = dict(sc=1 + 0.03 * hit)
        p['g'] = dict(rot=2.5 * S(t, 0.25), sc=1 + 0.012 * hit)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['malL'] = dict(sc=1 + 0.14 * w - 0.05 * s, rot=-12 * w + 8 * s, ty=20 * w - 40 * s)
        p['malR'] = dict(sc=1 + 0.14 * w - 0.05 * s, rot=12 * w - 8 * s, ty=20 * w - 40 * s)
        p['drum'] = dict(ty=-35 * s, sc=1 + 0.04 * s)
        p['g'] = dict(ty=lunge(t, 12, -25))
    r.walk, r.attack = walk, attack


@rig('shaman')
def _(r: Rig):
    r.bone('skull', ell(480, 430, 115, 140, f=26), (480, 540))
    r.bone('staff', poly([(625, 118), (805, 118), (800, 300), (705, 470), (630, 470)], f=10), (650, 460), crisp=True)
    r.wave('cloak', rect(200, 560, 780, 920, f=30), (480, 560), (0, 1), length=300, span=330)
    r.glow('shroom', key=(70, 140, 0.45, 0.6), mask=rect(600, 118, 820, 330, f=6))

    def walk(t, p):
        p['g'] = dict(rot=2.5 * S(t), sc=1 + 0.01 * S(t, 0.25, f=2))
        p['staff'] = dict(rot=4 * S(t, 0.15))
        p['skull'] = dict(rot=-2 * S(t, 0.1))
        p['cloak'] = dict(amp=10, ph=t)
        p['shroom'] = 0.3 + 0.3 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['staff'] = dict(rot=16 * w - 32 * s, ty=10 * w - 25 * s)
        p['skull'] = dict(ty=-10 * s)
        p['g'] = dict(ty=lunge(t, 12, -30), rot=3 * w - 4 * s)
        p['cloak'] = dict(amp=10 + 12 * s, ph=t * 2)
        p['shroom'] = 0.3 + 1.3 * s
    r.walk, r.attack = walk, attack


@rig('spore-bloom')
def _(r: Rig):
    r.bone('rootTL', rect(285, 118, 395, 275, f=18), (345, 265))
    r.bone('rootTR', rect(629, 118, 739, 275, f=18), (679, 265))
    r.bone('rootBL', rect(175, 790, 400, 925, f=18), (300, 800))
    r.bone('rootBR', rect(624, 790, 849, 925, f=18), (724, 800))
    r.wobble('cap', ell(512, 540, 360, 345, f=30), (512, 540), 360, lobes=6)

    def walk(t, p):
        b = S(t, f=2)
        p['g'] = dict(rot=2.5 * S(t), sx=1 + 0.03 * b, sy=1 - 0.025 * b)
        p['rootTL'] = p['rootBR'] = dict(ty=-16 * S(t))
        p['rootTR'] = p['rootBL'] = dict(ty=16 * S(t))
        p['cap'] = dict(amp=7, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        j = ring(t, 0.55, 3, 6)
        p['g'] = dict(ty=lunge(t, 10, -40), sx=1 + 0.08 * w + 0.08 * s + 0.04 * j, sy=1 + 0.08 * w - 0.12 * s - 0.04 * j)
        p['cap'] = dict(amp=7 + 10 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


@rig('brood-mother')
def _(r: Rig):
    insect_legs(r, [(290, 180, 445, 300), (285, 300, 440, 400), (285, 400, 440, 520)])
    r.bone('belly', ell(512, 680, 222, 235, f=30), (512, 470))
    r.bone('head', poly([(435, 110), (590, 110), (585, 265), (440, 265)], f=20), (512, 285))

    def walk(t, p):
        tripod(p, t, 3, amp=10)
        p['belly'] = dict(sx=1 + 0.035 * S(t, f=2), sy=1 + 0.025 * S(t, f=2))
        p['head'] = dict(rot=4 * S(t))
        p['g'] = dict(rot=1.5 * S(t))

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['head'] = dict(ty=18 * w - 45 * s, sy=1 + 0.1 * s)
        p['belly'] = dict(sc=1 + 0.04 * w - 0.05 * s)
        p['g'] = dict(ty=lunge(t, 12, -25))
        tripod(p, t * 0.5, 3, amp=5)
    r.walk, r.attack = walk, attack


# ================================================================ ПОДАВИТЕЛИ
@rig('rust-mite')
def _(r: Rig):
    insect_legs(r, [(190, 340, 330, 450), (170, 490, 310, 630), (200, 660, 330, 820)])
    M = [(285, 110), (480, 110), (480, 300), (285, 300)]
    r.bone('mandL', poly(M, f=16), (450, 300))
    r.bone('mandR', poly(mirror(M), f=16), (574, 300))

    def walk(t, p):
        tripod(p, t, 3, amp=11)
        p['mandL'] = dict(rot=-5 * S(t, f=3))
        p['mandR'] = dict(rot=5 * S(t, f=3))
        p['g'] = dict(tx=3 * S(t, f=4), rot=1.5 * S(t, f=2))

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['mandL'] = dict(rot=-22 * w + 14 * s)
        p['mandR'] = dict(rot=22 * w - 14 * s)
        p['g'] = dict(ty=lunge(t, 12, -38), tx=4 * ring(t, 0.5, 4, 6))
        tripod(p, t * 0.5, 3, amp=6)
    r.walk, r.attack = walk, attack


@rig('fog-wisp')
def _(r: Rig):
    r.swirl('swirl', ell(512, 470, 420, 420, f=60), (512, 420), 380)
    r.wave('trail', rect(300, 600, 720, 930, f=40), (512, 600), (0, 1), length=300, span=300)
    r.glow('core', mask=ell(512, 330, 110, 110, f=40))

    def walk(t, p):
        p['_pivot'] = (512, 420)
        p['g'] = dict(sc=1 + 0.04 * S(t), ty=8 * S(t, 0.25))
        p['swirl'] = dict(amp=7 * S(t))
        p['trail'] = dict(amp=28, ph=t)
        p['core'] = 0.25 + 0.25 * S(t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['_pivot'] = (512, 420)
        p['g'] = dict(sc=1 - 0.14 * w + 0.16 * s, ty=lunge(t, 10, -35))
        p['swirl'] = dict(amp=14 * w - 8 * s)
        p['trail'] = dict(amp=20 + 25 * s, ph=t * 2)
        p['core'] = 0.3 + 1.2 * s
    r.walk, r.attack = walk, attack


@rig('lull-moth')
def _(r: Rig):
    W = [(0, 250), (478, 330), (482, 760), (0, 760)]
    r.bone('wingL', poly(W, f=14), (482, 470))
    r.bone('wingR', poly(mirror(W), f=14), (542, 470))
    r.bone('antL', poly([(400, 280), (505, 280), (505, 395), (400, 395)], f=10), (500, 395))
    r.bone('antR', poly(mirror([(400, 280), (505, 280), (505, 395), (400, 395)]), f=10), (524, 395))

    def walk(t, p):
        f = C(t)
        p['wingL'] = dict(sx=0.81 + 0.19 * f, rot=-4 * S(t))
        p['wingR'] = dict(sx=0.81 + 0.19 * f, rot=4 * S(t))
        p['antL'] = dict(rot=-5 * S(t, 0.2))
        p['antR'] = dict(rot=5 * S(t, 0.2))
        p['g'] = dict(sc=1 + 0.02 * f, ty=-6 * f)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['wingL'] = dict(sx=1 + 0.04 * w - 0.4 * s, rot=-10 * w + 16 * s)
        p['wingR'] = dict(sx=1 + 0.04 * w - 0.4 * s, rot=10 * w - 16 * s)
        p['antL'] = dict(rot=-10 * s)
        p['antR'] = dict(rot=10 * s)
        p['g'] = dict(ty=lunge(t, 10, -35))
    r.walk, r.attack = walk, attack


# ================================================================ ВОЕНАЧАЛЬНИКИ
@rig('banner-bearer')
def _(r: Rig):
    r.bone('pole', poly([(222, 205), (390, 165), (700, 125), (775, 125), (775, 200),
                         (715, 565), (640, 565), (640, 470), (222, 485)], f=14), (675, 560))
    r.wave('flag', poly([(222, 190), (645, 160), (650, 480), (222, 500)], f=18), (650, 320), (-1, 0),
           length=300, span=420)
    biped_feet(r, (330, 855, 52, 36), (550, 860, 52, 36))

    def walk(t, p):
        step_feet(p, t, 14)
        p['g'] = dict(rot=2.5 * S(t), sc=1 + 0.01 * S(t, 0.25, f=2))
        p['pole'] = dict(rot=3 * S(t, 0.15))
        p['flag'] = dict(amp=14, ph=2 * t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['pole'] = dict(ty=30 * w - 75 * s, rot=6 * w - 5 * s)
        p['g'] = dict(ty=lunge(t, 12, -30), rot=-3 * w + 3 * s)
        p['flag'] = dict(amp=14 + 14 * s, ph=2 * t)
    r.walk, r.attack = walk, attack


@rig('captain')
def _(r: Rig):
    r.bone('armL', poly([(225, 410), (385, 410), (385, 700), (225, 700)], f=26), (385, 470))
    r.bone('horn', poly([(625, 225), (775, 225), (775, 425), (640, 445)], f=14), (650, 465))
    r.bone('crest', poly([(440, 118), (590, 118), (585, 335), (445, 335)], f=18), (512, 345))
    r.wave('cape', rect(250, 560, 780, 900, f=26), (512, 560), (0, 1), length=300, span=300)

    def walk(t, p):
        p['g'] = dict(rot=2.5 * S(t), sc=1 + 0.012 * S(t, 0.25, f=2), ty=-5 * S(t, 0.25, f=2))
        p['crest'] = dict(rot=5 * S(t, 0.15))
        p['horn'] = dict(rot=3 * S(t, 0.1))
        p['armL'] = dict(ty=-10 * S(t))
        p['cape'] = dict(amp=12, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['g'] = dict(rot=8 * w - 10 * s, ty=lunge(t, 15, -35))
        p['armL'] = dict(ty=25 * w - 55 * s, sc=1 + 0.05 * s)
        p['crest'] = dict(rot=-6 * w + 12 * ring(t, 0.48, 3, 5))
        p['horn'] = dict(rot=6 * w - 4 * s)
        p['cape'] = dict(amp=12 + 12 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


@rig('high-shaman')
def _(r: Rig):
    r.bone('crown', poly([(230, 118), (800, 118), (770, 335), (260, 335)], f=24), (512, 390))
    r.bone('staff', poly([(705, 215), (800, 215), (765, 565), (685, 565)], f=10), (705, 480), crisp=True)
    r.wave('cloak', rect(220, 560, 800, 920, f=30), (512, 560), (0, 1), length=300, span=330)
    r.glow('flame', key=(70, 150, 0.45, 0.55), mask=rect(700, 200, 800, 320, f=6))

    def walk(t, p):
        p['g'] = dict(rot=2 * S(t), sc=1 + 0.01 * S(t, 0.25, f=2))
        p['crown'] = dict(rot=2 * S(t, 0.1))
        p['staff'] = dict(rot=3 * S(t, 0.2))
        p['cloak'] = dict(amp=12, ph=t)
        p['flame'] = 0.4 + 0.4 * noise(t, 9, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['staff'] = dict(rot=-10 * w - 6 * s, sc=1 + 0.08 * w, ty=15 * w - 55 * s)
        p['crown'] = dict(ty=-15 * s, rot=-3 * w)
        p['g'] = dict(ty=lunge(t, 10, -25))
        p['cloak'] = dict(amp=12 + 14 * s, ph=t * 2)
        p['flame'] = 0.5 + 0.8 * w + 1.5 * s
    r.walk, r.attack = walk, attack


# ================================================================ БОССЫ
@rig('boss-warlord', **BOSS)
def _(r: Rig):
    r.bone('standard', poly([(185, 115), (335, 115), (375, 360), (365, 525), (215, 505), (185, 300)], f=16),
           (360, 500))
    r.wave('flag', rect(215, 230, 315, 500, f=16), (270, 230), (0, 1), length=260, span=260)
    r.bone('axe', poly([(668, 225), (840, 225), (840, 480), (700, 490), (655, 420)], f=10), (660, 470),
           crisp=True)
    r.wave('fur', rect(330, 620, 700, 880, f=24), (512, 620), (0, 1), length=320, span=260)

    def walk(t, p):
        p['g'] = dict(rot=2 * S(t), sc=1 + 0.015 * S(t, 0.25, f=2), ty=-6 * S(t, 0.25, f=2))
        p['standard'] = dict(rot=3 * S(t, 0.2))
        p['flag'] = dict(amp=10, ph=t * 2)
        p['axe'] = dict(rot=4 * S(t, 0.1))
        p['fur'] = dict(amp=8, ph=t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['axe'] = dict(rot=22 * w - 22 * s, ty=16 * w - 48 * s)
        p['standard'] = dict(rot=-4 * w + 3 * s)
        p['flag'] = dict(amp=10 + 10 * s, ph=t * 2)
        p['g'] = dict(ty=lunge(t, 15, -38), rot=3 * w - 4 * s, tx=5 * ring(t, 0.5, 4, 6))
        p['fur'] = dict(amp=8 + 6 * s, ph=t * 2)
    r.walk, r.attack = walk, attack


@rig('boss-hive-queen', **BOSS)
def _(r: Rig):
    insect_legs(r, [(290, 170, 430, 300), (290, 300, 425, 420), (290, 420, 425, 560)], f=10)
    r.bone('belly', ell(512, 660, 175, 250, f=30), (512, 420))
    r.bone('head', poly([(380, 118), (645, 118), (640, 330), (385, 330)], f=22), (512, 340))
    M = [(395, 118), (490, 118), (490, 240), (395, 240)]
    r.bone('mandL', poly(M, f=12), (480, 235), parent='head')
    r.bone('mandR', poly(mirror(M), f=12), (544, 235), parent='head')
    Wg = [(318, 300), (428, 288), (430, 650), (318, 650)]
    r.bone('wingL', poly(Wg, f=10), (425, 300))
    r.bone('wingR', poly(mirror(Wg), f=10), (599, 300))
    r.wave('sting', rect(440, 760, 585, 910, f=16), (512, 760), (0, 1), length=300, span=150)
    r.glow('amber', key=(20, 55, 0.5, 0.6))

    def walk(t, p):
        tripod(p, t, 3, amp=7)
        p['wingL'] = dict(rot=-3 * S(t, f=3), sx=1 + 0.05 * S(t, f=3))
        p['wingR'] = dict(rot=3 * S(t, f=3), sx=1 + 0.05 * S(t, f=3))
        p['belly'] = dict(sx=1 + 0.03 * S(t), sy=1 + 0.02 * S(t))
        p['head'] = dict(rot=2 * S(t, 0.2))
        p['mandL'] = dict(rot=-4 * S(t, f=2))
        p['mandR'] = dict(rot=4 * S(t, f=2))
        p['sting'] = dict(amp=10, ph=t)
        p['g'] = dict(rot=1.2 * S(t))
        p['amber'] = 0.15 + 0.15 * S(t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['head'] = dict(ty=20 * w - 45 * s)
        p['mandL'] = dict(rot=-20 * w + 12 * s)
        p['mandR'] = dict(rot=20 * w - 12 * s)
        p['belly'] = dict(sc=1 + 0.03 * w - 0.04 * s)
        p['wingL'] = dict(rot=-6 * w - 3 * S(t, f=3), sx=1 + 0.06 * S(t, f=3))
        p['wingR'] = dict(rot=6 * w + 3 * S(t, f=3), sx=1 + 0.06 * S(t, f=3))
        p['g'] = dict(ty=lunge(t, 10, -22))
        p['sting'] = dict(amp=10 + 10 * w, ph=t)
        p['amber'] = 0.15 + 0.5 * s
        tripod(p, t * 0.5, 3, amp=4)
    r.walk, r.attack = walk, attack


@rig('boss-lich', **BOSS)
def _(r: Rig):
    r.bone('skull', ell(492, 270, 80, 80, f=22), (492, 330))
    r.bone('staff', poly([(600, 118), (705, 118), (705, 660), (612, 660)], f=12), (655, 480))
    r.wave('hem', rect(300, 540, 730, 920, f=40), (512, 540), (0, 1), length=260, span=360)
    r.glow('ice', key=(170, 215, 0.25, 0.7))

    def walk(t, p):
        p['g'] = dict(ty=10 * S(t), sc=1 + 0.015 * S(t, 0.25))
        p['staff'] = dict(rot=3 * S(t, 0.2))
        p['skull'] = dict(rot=-3 * S(t, 0.1))
        p['hem'] = dict(amp=18, ph=t)
        p['ice'] = 0.25 + 0.25 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['staff'] = dict(rot=-12 * w - 10 * s, sc=1 + 0.08 * w + 0.04 * s, ty=20 * w - 60 * s)
        p['skull'] = dict(ty=8 * w - 15 * s)
        p['g'] = dict(ty=lunge(t, 12, -28), sc=1 + 0.03 * s)
        p['hem'] = dict(amp=18 + 22 * s, ph=t * 2)
        p['ice'] = 0.3 + 0.6 * w + 1.4 * s
    r.walk, r.attack = walk, attack


@rig('boss-colossus', **BOSS)
def _(r: Rig):
    F = [(118, 545), (320, 530), (330, 800), (118, 800)]
    r.bone('fistL', poly(F, f=28), (300, 470))
    r.bone('fistR', poly(mirror(F), f=28), (724, 470))
    r.bone('treeL', ell(270, 400, 85, 85, f=20), (270, 460))
    r.bone('treeR', ell(754, 400, 85, 85, f=20), (754, 460))
    r.glow('rune', key=(150, 210, 0.25, 0.45), mask=rect(360, 380, 670, 640, f=6))

    def walk(t, p):
        step = (1 - C(t, f=2)) / 2
        p['g'] = dict(rot=1.5 * S(t), sc=1 + 0.015 * step, ty=-6 * step,
                      tx=3 * ring(t % 0.5, 0.0, 6, 14))
        p['fistL'] = dict(ty=-22 * S(t))
        p['fistR'] = dict(ty=22 * S(t))
        p['treeL'] = dict(rot=4 * S(t, -0.15))
        p['treeR'] = dict(rot=4 * S(t, -0.15))
        p['rune'] = 0.25 + 0.2 * S(t)

    def attack(t, p):
        w, s = windup(t), strike(t)
        sh = ring(t, 0.48, 5, 6)
        p['fistL'] = dict(ty=35 * w - 65 * s, sc=1 + 0.14 * w - 0.05 * s, rot=8 * s)
        p['fistR'] = dict(ty=35 * w - 65 * s, sc=1 + 0.14 * w - 0.05 * s, rot=-8 * s)
        p['treeL'] = dict(rot=-6 * w + 10 * sh)
        p['treeR'] = dict(rot=6 * w - 10 * sh)
        p['g'] = dict(ty=lunge(t, 12, -25), tx=10 * sh)
        p['rune'] = 0.3 + 1.3 * s
    r.walk, r.attack = walk, attack


@rig('boss-dragon', **BOSS)
def _(r: Rig):
    Wg = [(0, 250), (300, 160), (432, 285), (448, 420), (425, 620), (0, 620)]
    r.bone('wingL', poly(Wg, f=16), (442, 340))
    r.bone('wingR', poly(mirror(Wg), f=16), (582, 340))
    r.bone('head', poly([(440, 110), (585, 110), (590, 300), (435, 300)], f=40), (512, 340))
    r.wave('tail', rect(395, 590, 630, 915, f=24), (512, 590), (0, 1), length=520, span=310, power=1.6)
    r.glow('heat', key=(8, 45, 0.55, 0.5))

    def walk(t, p):
        flap = C(t)
        p['wingL'] = dict(sx=0.86 + 0.14 * flap, rot=6 * S(t))
        p['wingR'] = dict(sx=0.86 + 0.14 * flap, rot=-6 * S(t))
        p['head'] = dict(rot=3 * S(t, 0.2))
        p['tail'] = dict(amp=42, ph=t)
        p['g'] = dict(sc=1 + 0.02 * flap, ty=-8 * flap)
        p['heat'] = 0.3 + 0.25 * S(t, f=2)

    def attack(t, p):
        w, s = windup(t), strike(t)
        p['head'] = dict(ty=30 * w - 70 * s, sc=1 - 0.05 * w + 0.06 * s)
        p['wingL'] = dict(sx=1 + 0.05 * w - 0.08 * s, rot=-8 * w + 8 * s)
        p['wingR'] = dict(sx=1 + 0.05 * w - 0.08 * s, rot=8 * w - 8 * s)
        p['tail'] = dict(amp=30 + 40 * w, ph=t * 1.5)
        p['g'] = dict(ty=lunge(t, 12, -28))
        p['heat'] = 0.3 + 0.6 * w + 1.4 * s
    r.walk, r.attack = walk, attack


def build(id_, src_path):
    from anim_engine import Rig, centroid, load
    spec = RIGS[id_]
    src = load(src_path)
    r = Rig(id_, src, centroid(src), n_walk=spec['n_walk'], n_attack=spec['n_attack'], hit=spec['hit'])
    spec['build'](r)
    return r
