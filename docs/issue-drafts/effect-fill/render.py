import math, random, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

PX = 10          # px per mm
W = 80           # tile size mm
S = 1.0          # line interval mm
N = W * PX
FONT = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 26)
FONTB = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 30)

# heart shape in mm
def heart():
    pts = []
    for i in range(400):
        t = 2 * math.pi * i / 400
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((W / 2 + x * 2.3, W / 2 - y * 2.3 - 2))
    return pts

HEART = heart()
mimg = Image.new('L', (N, N), 0)
ImageDraw.Draw(mimg).polygon([(x * PX, y * PX) for x, y in HEART], fill=255)
MASK = np.array(mimg) > 0

def inside(x, y):
    i, j = int(y * PX), int(x * PX)
    return 0 <= i < N and 0 <= j < N and MASK[i, j]

def noise_field(seed, cells=6):
    rng = np.random.default_rng(seed)
    g = (rng.random((cells, cells)) * 255).astype(np.uint8)
    f = np.array(Image.fromarray(g).resize((N, N), Image.BICUBIC), dtype=float) / 255
    return (f - f.min()) / (f.max() - f.min())

def subdivide(path, step=0.4):
    out = [path[0]]
    for (x0, y0), (x1, y1) in zip(path, path[1:]):
        d = math.hypot(x1 - x0, y1 - y0)
        k = max(1, int(d / step))
        for i in range(1, k + 1):
            out.append((x0 + (x1 - x0) * i / k, y0 + (y1 - y0) * i / k))
    return out

def clip_paths(path):
    """split a polyline where it leaves the shape"""
    res, cur = [], []
    for p in subdivide(path, 0.25):
        if inside(*p):
            cur.append(p)
        else:
            if len(cur) > 1: res.append(cur)
            cur = []
    if len(cur) > 1: res.append(cur)
    return res

# ---------- patterns ----------
def maze(seed, pitch=2 * S):
    """random spanning tree on a coarse grid, traced around: one continuous loop per region"""
    rnd = random.Random(seed)
    n = int(W / pitch)
    def sq_in(a, b):  # fine pixel square (a,b) of size S fully inside?
        x0, y0 = a * S, b * S
        return all(inside(x0 + dx, y0 + dy) for dx in (0.05, S - 0.05) for dy in (0.05, S - 0.05))
    ok = {(i, j) for i in range(n) for j in range(n) if sq_in(2 * i, 2 * j)}
    filled, seen = set(), set()
    for start in sorted(ok):
        if start in seen: continue
        stack = [start]; seen.add(start); filled.add((2 * start[0], 2 * start[1]))
        while stack:
            i, j = stack[-1]
            nb = [(i + di, j + dj) for di, dj in ((1, 0), (-1, 0), (0, 1), (0, -1))]
            nb = [q for q in nb if q in ok and q not in seen and sq_in(i + q[0], j + q[1])]
            if not nb: stack.pop(); continue
            q = rnd.choice(nb); seen.add(q)
            filled.add((2 * q[0], 2 * q[1])); filled.add((i + q[0], j + q[1]))
            stack.append(q)
    # boundary edges, filled pixel on the left
    nxt = {}
    for a, b in filled:
        if (a, b - 1) not in filled: nxt[(a + 1, b)] = (a, b)
        if (a + 1, b) not in filled: nxt[(a + 1, b + 1)] = (a + 1, b)
        if (a, b + 1) not in filled: nxt[(a, b + 1)] = (a + 1, b + 1)
        if (a - 1, b) not in filled: nxt[(a, b)] = (a, b + 1)
    loops = []
    while nxt:
        v0 = next(iter(nxt)); loop = [v0]; v = nxt.pop(v0)
        while v != v0:
            loop.append(v); v = nxt.pop(v)
        loop.append(v0)
        # offset by half a pixel so lines are centred in the corridors
        loops.append([(x * S, y * S) for x, y in loop])
    return loops

def chaikin(path, it=2):
    for _ in range(it):
        out = [path[0]]
        for (x0, y0), (x1, y1) in zip(path, path[1:]):
            out += [(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1), (0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1)]
        out.append(path[-1]); path = out
    return path

def hilbert(order=6):
    n = 2 ** order; cell = W / n
    def d2xy(d):
        x = y = 0; t = d; s = 1
        while s < n:
            rx = 1 & (t // 2); ry = 1 & (t ^ rx)
            if ry == 0:
                if rx == 1: x, y = s - 1 - x, s - 1 - y
                x, y = y, x
            x += s * rx; y += s * ry; t //= 4; s *= 2
        return x, y
    pts = [((x + 0.5) * cell, (y + 0.5) * cell) for x, y in map(d2xy, range(n * n))]
    return clip_paths(pts)

def spiral():
    cx, cy = W / 2, W / 2 + 4
    pts, th = [], 0.0
    while True:
        r = S * th / (2 * math.pi)
        if r > W * 0.75: break
        pts.append((cx + r * math.cos(th), cy + r * math.sin(th)))
        th += min(0.3, 0.3 / max(r, 0.5) * 2)
    return clip_paths(pts)

def waves(amp=1.6, lam=9.0):
    res = []
    y = S / 2; k = 0
    while y < W:
        xs = [i * 0.25 for i in range(int(W / 0.25) + 1)]
        if k % 2: xs.reverse()
        res += clip_paths([(x, y + amp * math.sin(2 * math.pi * x / lam)) for x in xs])
        y += S; k += 1
    return res

def scan():
    res = []; y = S / 2; k = 0
    while y < W:
        xs = [0, W] if k % 2 == 0 else [W, 0]
        res += clip_paths([(xs[0], y), (xs[1], y)])
        y += S; k += 1
    return res

# ---------- rendering ----------
def wood(seed=3):
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:N, 0:N]
    grain = np.sin((xx * 0.012 + np.sin(yy * 0.004) * 3) * 6) * 0.5 + 0.5
    n = np.array(Image.fromarray((rng.random((N // 8, N // 8)) * 255).astype(np.uint8)).resize((N, N), Image.BICUBIC), float) / 255
    t = 0.75 * grain + 0.25 * n
    base = np.array([226, 190, 142], float)
    dark = np.array([206, 164, 112], float)
    return base[None, None] * (1 - t[..., None] * 0.6) + dark[None, None] * (t[..., None] * 0.6)

WOOD = wood()

def render(paths, power=None, title=''):
    """power(x, y, s) -> 0..1, s = path length so far (mm)"""
    burn = Image.new('L', (N, N), 0)
    d = ImageDraw.Draw(burn)
    for p in paths:
        p = subdivide(p, 0.4); s = 0.0
        for (x0, y0), (x1, y1) in zip(p, p[1:]):
            seg = math.hypot(x1 - x0, y1 - y0)
            v = 0.9 if power is None else power((x0 + x1) / 2, (y0 + y1) / 2, s)
            s += seg
            d.line([(x0 * PX, y0 * PX), (x1 * PX, y1 * PX)], fill=int(255 * max(0, min(1, v))), width=3)
    b = np.array(burn.filter(ImageFilter.GaussianBlur(1.1)), float) / 255
    b = 1 - np.exp(-2.6 * b)
    char = np.array([58, 34, 20], float)
    img = WOOD * (1 - b[..., None]) + char[None, None] * b[..., None]
    out = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    ImageDraw.Draw(out).line([(x * PX, y * PX) for x, y in HEART + [HEART[0]]], fill=(150, 110, 70), width=1)
    return out

def tile(img, title, sub=''):
    t = Image.new('RGB', (N, N + 90), (250, 248, 244))
    t.paste(img, (0, 90))
    d = ImageDraw.Draw(t)
    d.text((16, 12), title, font=FONTB, fill=(30, 30, 30))
    d.text((16, 52), sub, font=FONT, fill=(110, 110, 110))
    return t

if __name__ == '__main__':
    out = sys.argv[1]
    nz = noise_field(7)
    nzp = lambda x, y, s: 0.2 + 0.8 * nz[min(N - 1, int(y * PX)), min(N - 1, int(x * PX))]
    along = lambda x, y, s: 0.25 + 0.75 * (0.5 + 0.5 * math.sin(2 * math.pi * s / 120))
    cx, cy = W / 2, W / 2 + 4
    radial = lambda x, y, s: 0.2 + 0.8 * (0.5 + 0.5 * math.cos(math.hypot(x - cx, y - cy) / 3.2))
    grad = lambda x, y, s: 0.15 + 0.85 * (x / W)
    mz = maze(11)
    mzr = [chaikin(p) for p in mz]
    hb = hilbert()
    sp = spiral()
    items = [
        (render(scan()), 'Zeilenweise', 'zum Vergleich'),
        (render(mz), 'Labyrinth', 'eine durchgehende Linie'),
        (render(mzr), 'Labyrinth gerundet', 'Ecken geglättet'),
        (render(hb), 'Hilbert-Kurve', 'technisch, gleichmäßig'),
        (render(sp), 'Spirale', 'von der Mitte nach außen'),
        (render(waves()), 'Wellen', 'Zeilen als Sinus'),
        (render(mzr, nzp), 'Labyrinth + Rauschen', 'Leistung 20–100 %'),
        (render(mzr, along), 'Labyrinth + Puls', 'Leistung wechselt entlang Pfad'),
        (render(sp, radial), 'Spirale + Ringe', 'Leistung nach Radius'),
        (render(hb, grad), 'Hilbert + Verlauf', 'Leistung links→rechts'),
        (render(waves(), nzp), 'Wellen + Rauschen', 'Leistung 20–100 %'),
        (render(mz, nzp), 'Labyrinth eckig + Rauschen', 'Leistung 20–100 %'),
    ]
    tiles = []
    for i, (img, a, b) in enumerate(items):
        t = tile(img, a, b); tiles.append(t)
        t.save(f'{out}/{i + 1:02d}-{a.lower().replace(" ", "-").replace("+", "").replace("--", "-")}.png')
    cols, gap = 3, 24
    rows = math.ceil(len(tiles) / cols)
    th = N + 90
    sheet = Image.new('RGB', (cols * N + (cols + 1) * gap, rows * th + (rows + 1) * gap), (250, 248, 244))
    for i, t in enumerate(tiles):
        sheet.paste(t, (gap + (i % cols) * (N + gap), gap + (i // cols) * (th + gap)))
    sheet.save(f'{out}/uebersicht.png')
    # zoom of the maze for detail
    z = render(mzr, nzp).crop((200, 250, 600, 650)).resize((800, 800), Image.LANCZOS)
    z.save(f'{out}/detail-labyrinth-rauschen.png')
    print('loops in maze:', len(mz), 'points:', sum(len(p) for p in mz))
