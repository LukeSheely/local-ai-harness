"""Builds "Portable Display", an all-caps monoline display font in the style of the PS Vita logo lettering.

Each glyph is drawn as center lines with rounded corners, thickened into strokes, and clipped
to the glyph box so diagonal strokes get flat cuts at the baseline and cap height.

    pip install fonttools shapely brotli
    python build_font.py
"""
import math
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.misc.timeTools import timestampNow
from fontTools.pens.ttGlyphPen import TTGlyphPen
from shapely.geometry import LineString, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

NAME = "Portable Display"
FILE = "PortableDisplay"
OUT = Path(__file__).parent
WEB_OUT = OUT.parent / "static" / "fonts"

H = 700            # cap height
SW = 112           # stroke width
WIDEN = 1.3        # the logo's letters are extended
s = SW / 2
T, B, M = H - s, s, H / 2   # top, bottom and middle center lines
R = 185            # default corner radius (on the center line)
BEARING = 70
OVER = 80          # how far open stroke ends extend past the box before clipping


def fillet(points, closed=False):
    """Polyline through (x, y) or (x, y, radius) points, with each corner rounded by its radius."""
    pts = [(p[0], p[1], p[2] if len(p) > 2 else R) for p in points]
    n = len(pts)
    out = []
    for i in range(n):
        x, y, r = pts[i]
        if not closed and i in (0, n - 1) or r <= 0:
            out.append((x, y))
            continue
        px, py, _ = pts[i - 1]
        nx, ny, _ = pts[(i + 1) % n]
        a = math.hypot(px - x, py - y)
        b = math.hypot(nx - x, ny - y)
        u = ((px - x) / a, (py - y) / a)
        v = ((nx - x) / b, (ny - y) / b)
        cos = max(-1, min(1, u[0] * v[0] + u[1] * v[1]))
        theta = math.acos(cos)              # angle between the two segments
        if theta < 1e-3 or abs(theta - math.pi) < 1e-3:
            out.append((x, y))
            continue
        t = r / math.tan(theta / 2)         # distance from the corner to where the arc starts
        t = min(t, a / 2 if (closed or i - 1 > 0) else a, b / 2 if (closed or i + 1 < n - 1) else b)
        r = t * math.tan(theta / 2)
        p1 = (x + u[0] * t, y + u[1] * t)
        p2 = (x + v[0] * t, y + v[1] * t)
        bis = (u[0] + v[0], u[1] + v[1])
        bl = math.hypot(*bis)
        d = r / math.sin(theta / 2)
        c = (x + bis[0] / bl * d, y + bis[1] / bl * d)
        a1 = math.atan2(p1[1] - c[1], p1[0] - c[0])
        a2 = math.atan2(p2[1] - c[1], p2[0] - c[0])
        da = (a2 - a1 + math.pi) % (2 * math.pi) - math.pi
        steps = max(4, int(abs(da) / (math.pi / 24)))
        out += [(c[0] + r * math.cos(a1 + da * k / steps), c[1] + r * math.sin(a1 + da * k / steps))
                for k in range(steps + 1)]
    if closed:
        out.append(out[0])
    # Drop repeated points (where two arcs meet): zero-length segments make the stroke outline spike.
    return [p for i, p in enumerate(out) if i == 0 or math.dist(p, out[i - 1]) > 0.5]


def strokes(*paths, closed=()):
    shapes = []
    for i, p in enumerate(paths):
        line = LineString(fillet(p, closed=i in closed))
        shapes.append(line.buffer(s, cap_style="flat", join_style="mitre", mitre_limit=8))
    return unary_union(shapes)


def dot(x, y=0, size=SW):
    return box(x - size / 2, y, x + size / 2, y + size)


GLYPHS = {}


def glyph(chars, width, bottom=0, top=H):
    w = round(width * WIDEN) if width >= 300 else width
    def register(fn):
        for ch in chars:
            GLYPHS[ch] = (fn, w, bottom, top)
        return fn
    return register


def ext(y):  # pushes an open end past the top or bottom so clipping cuts it flat
    return y + OVER if y > H / 2 else y - OVER


# ---------- letters ----------
@glyph("A", 780)
def _(W):
    apex, legs = (W / 2, H + 120), [(s * 0.6, -OVER), (W - s * 0.6, -OVER)]
    bar_y = 190
    lx = legs[0][0] + (apex[0] - legs[0][0]) * (bar_y + OVER) / (apex[1] + OVER)
    return strokes([legs[0], apex, legs[1]], [(lx, bar_y), (W - lx, bar_y)])

@glyph("B", 640)
def _(W):
    return strokes([(s, -OVER), (s, T, 0), (W - s - 50, T), (W - s - 50, M), (s, M, 0)],
                   [(s, M), (W - s, M), (W - s, B), (s - OVER, B)])

@glyph("C", 640)
def _(W): return strokes([(W + OVER, T), (s, T), (s, B), (W + OVER, B)])

@glyph("D", 680)
def _(W): return strokes([(s, B, 0), (s, T, 0), (W - s, T, 200), (W - s, B, 200)], closed=(0,))

@glyph("E", 600)
def _(W): return strokes([(W + OVER, T), (s, T), (s, B), (W + OVER, B)], [(s, M), (W - 40, M)])

@glyph("F", 600)
def _(W): return strokes([(W + OVER, T), (s, T), (s, -OVER)], [(s, M), (W - 40, M)])

@glyph("G", 660)
def _(W): return strokes([(W + OVER, T), (s, T), (s, B), (W - s, B), (W - s, M, 0), (W * 0.45, M)])

@glyph("H", 640)
def _(W): return strokes([(s, -OVER), (s, H + OVER)], [(W - s, -OVER), (W - s, H + OVER)], [(s, M), (W - s, M)])

@glyph("I", SW)
def _(W): return strokes([(s, -OVER), (s, H + OVER)])

@glyph("J", 560)
def _(W): return strokes([(W - s, H + OVER), (W - s, B), (s, B), (s, 230)])

@glyph("K", 640)
def _(W):
    return strokes([(s, -OVER), (s, H + OVER)], [(W + 40, H + OVER), (s, M - 20, 0), (W + 40, -OVER)])

@glyph("L", 560)
def _(W): return strokes([(s, H + OVER), (s, B), (W + OVER, B)])

@glyph("M", 860)
def _(W):
    return strokes([(s, -OVER), (s, H + 140, 0), (W / 2, 120, 0), (W - s, H + 140, 0), (W - s, -OVER)])

@glyph("N", 680)
def _(W): return strokes([(s, -OVER), (s, H + 140, 0), (W - s, -140, 0), (W - s, H + OVER)])

@glyph("O", 720)
def _(W): return strokes([(s, B, 200), (s, T, 200), (W - s, T, 200), (W - s, B, 200)], closed=(0,))

@glyph("P", 640)  # top bar has no stem above the middle, like the logo
def _(W): return strokes([(-OVER, T), (W - s, T), (W - s, M), (s, M), (s, -OVER)])

@glyph("Q", 720)
def _(W):
    o = strokes([(s, B, 200), (s, T, 200), (W - s, T, 200), (W - s, B, 200)], closed=(0,))
    return o.union(strokes([(W * 0.55, 210), (W + 60, -120)]))

@glyph("R", 660)
def _(W):
    return strokes([(-OVER, T), (W - s - 20, T), (W - s - 20, M), (s, M), (s, -OVER)],
                   [(W * 0.42, M, 0), (W + 40, -OVER)])

@glyph("S", 700)  # top bar, one vertical, bottom bar: the logo's S
def _(W):
    x = W * 0.47
    return strokes([(W + OVER, T), (x, T, 170), (x, B, 170), (-OVER, B)])

@glyph("T", 680)
def _(W): return strokes([(-OVER, T), (W + OVER, T)], [(W / 2, T), (W / 2, -OVER)])

@glyph("U", 660)
def _(W): return strokes([(s, H + OVER), (s, B, 200), (W - s, B, 200), (W - s, H + OVER)])

@glyph("V", 740)
def _(W): return strokes([(s * 0.6, H + OVER), (W / 2, -60, 0), (W - s * 0.6, H + OVER)])

@glyph("W", 1040)
def _(W):
    return strokes([(s * 0.6, H + OVER), (W * 0.26, -60, 0), (W / 2, H - 40, 0),
                    (W * 0.74, -60, 0), (W - s * 0.6, H + OVER)])

@glyph("X", 700)
def _(W): return strokes([(0, -OVER), (W, H + OVER)], [(0, H + OVER), (W, -OVER)])

@glyph("Y", 700)
def _(W): return strokes([(s * 0.6, H + OVER), (W / 2, M - 20, 0), (W - s * 0.6, H + OVER)], [(W / 2, M), (W / 2, -OVER)])

@glyph("Z", 640)
def _(W): return strokes([(-OVER, T), (W - s, T, 0), (s, B, 0), (W + OVER, B)])

# ---------- digits ----------
@glyph("0", 600)
def _(W): return strokes([(s, B, 180), (s, T, 180), (W - s, T, 180), (W - s, B, 180)], closed=(0,))

@glyph("1", 340)
def _(W): return strokes([(-OVER, T), (W - s, T, 90), (W - s, -OVER)])

@glyph("2", 600)
def _(W): return strokes([(-OVER, T), (W - s, T), (W - s, M), (s, M), (s, B), (W + OVER, B)])

@glyph("3", 600)
def _(W): return strokes([(-OVER, T), (W - s, T), (W - s, B), (-OVER, B)], [(W * 0.3, M), (W - s, M)])

@glyph("4", 620)
def _(W): return strokes([(s, H + OVER), (s, M + 40), (W + OVER, M + 40)], [(W - s - 90, H + OVER), (W - s - 90, -OVER)])

@glyph("5", 600)
def _(W): return strokes([(W + OVER, T), (s, T, 0), (s, M, 0), (W - s, M), (W - s, B), (-OVER, B)])

@glyph("6", 600)
def _(W): return strokes([(W + OVER, T), (s, T), (s, B), (W - s, B), (W - s, M), (s, M, 0)])

@glyph("7", 600)
def _(W): return strokes([(-OVER, T), (W - s, T, 0), (W * 0.32, -OVER)])

@glyph("8", 600)
def _(W):
    return strokes([(s, B, 180), (s, T, 180), (W - s, T, 180), (W - s, B, 180)], [(s, M), (W - s, M)], closed=(0,))

@glyph("9", 600)
def _(W): return strokes([(W - s, M, 0), (s, M), (s, T), (W - s, T), (W - s, B), (-OVER, B)])

# ---------- punctuation ----------
@glyph(".", SW)
def _(W): return dot(s)

@glyph(",", SW, bottom=-150)
def _(W): return dot(s).union(strokes([(s, 40), (s - 20, -150)]))

@glyph(":", SW)
def _(W): return dot(s).union(dot(s, 400))

@glyph(";", SW, bottom=-150)
def _(W): return GLYPHS[","][0](W).union(dot(s, 400))

@glyph("!", SW)
def _(W): return dot(s).union(strokes([(s, H + OVER), (s, 220)]))

@glyph("?", 560)
def _(W): return strokes([(-OVER, T), (W - s, T), (W - s, M), (W / 2, M), (W / 2, 220, 0)]).union(dot(W / 2))

@glyph("-", 340)
def _(W): return strokes([(-OVER, M), (W + OVER, M)])

@glyph("_", 600, bottom=-120)
def _(W): return strokes([(-OVER, -80), (W + OVER, -80)])

@glyph("'", SW)
def _(W): return strokes([(s, H + OVER), (s, H - 220)])

@glyph('"', 3 * SW)
def _(W): return strokes([(s, H + OVER), (s, H - 220)], [(W - s, H + OVER), (W - s, H - 220)])

@glyph("/", 420, bottom=-60, top=H + 60)
def _(W): return strokes([(0, -140), (W, H + 140)])

@glyph("(", 230, bottom=-110, top=H + 110)
def _(W): return strokes([(W + OVER, H + 110 - s), (s, H + 110 - s, 120), (s, -110 + s, 120), (W + OVER, -110 + s)])

@glyph(")", 230, bottom=-110, top=H + 110)
def _(W): return strokes([(-OVER, H + 110 - s), (W - s, H + 110 - s, 120), (W - s, -110 + s, 120), (-OVER, -110 + s)])

@glyph("+", 460)
def _(W): return strokes([(-OVER, 320), (W + OVER, 320)], [(W / 2, 320 - W / 2), (W / 2, 320 + W / 2)])

@glyph("=", 460)
def _(W): return strokes([(-OVER, 220), (W + OVER, 220)], [(-OVER, 430), (W + OVER, 430)])

@glyph("%", 700)
def _(W):
    rw, rh = 280, 300
    ring = lambda x0, y0: strokes([(x0 + s, y0 + s, 80), (x0 + s, y0 + rh - s, 80), (x0 + rw - s, y0 + rh - s, 80),
                                   (x0 + rw - s, y0 + s, 80)], closed=(0,))
    return unary_union([ring(0, H - rh), ring(W - rw, 0), strokes([(W * 0.2, -OVER), (W * 0.8, H + OVER)])])


# ---------- build ----------
def to_glyph(shape):
    pen = TTGlyphPen(None)
    polys = [shape] if isinstance(shape, Polygon) else list(getattr(shape, "geoms", []))
    for poly in polys:
        poly = orient(poly.simplify(1.0), sign=-1.0)  # TrueType: outer contours clockwise
        for ring in [poly.exterior, *poly.interiors]:
            coords = [(round(x), round(y)) for x, y in ring.coords[:-1]]
            coords = [c for i, c in enumerate(coords) if c != coords[i - 1]]
            if len(coords) < 3:
                continue
            pen.moveTo(coords[0])
            for c in coords[1:]:
                pen.lineTo(c)
            pen.closePath()
    return pen.glyph()


def main():
    order = [".notdef", "space"]
    glyphs, metrics, cmap = {}, {}, {32: "space"}

    notdef = box(0, 0, 500, H).difference(box(SW, SW, 500 - SW, H - SW))
    glyphs[".notdef"] = to_glyph(notdef)
    metrics[".notdef"] = (500 + 2 * BEARING, BEARING)
    glyphs["space"] = TTGlyphPen(None).glyph()
    metrics["space"] = (300, 0)

    for ch, (fn, width, bottom, top) in GLYPHS.items():
        name = f"uni{ord(ch):04X}"
        shape = fn(width).intersection(box(0, bottom, width, top))
        glyphs[name] = to_glyph(shape)
        metrics[name] = (width + 2 * BEARING, BEARING)
        order.append(name)
        cmap[ord(ch)] = name
        if ch.isalpha():
            cmap[ord(ch.lower())] = name  # all caps: lowercase uses the same shapes

    # Glyph coordinates start at x=0; shift everything right by the left side bearing.
    for name, g in glyphs.items():
        if getattr(g, "numberOfContours", 0) > 0:
            g.coordinates.translate((metrics[name][1], 0))

    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    for name, g in glyphs.items():
        g.recalcBounds(fb.font["glyf"])
    fb.setupHorizontalMetrics({n: (adv, getattr(glyphs[n], "xMin", 0)) for n, (adv, _) in metrics.items()})
    fb.setupHorizontalHeader(ascent=900, descent=-250)
    # Windows rejects fonts without a full name (name ID 4), the Regular flag or a code page.
    fb.setupNameTable({"familyName": NAME, "styleName": "Regular", "fullName": f"{NAME} Regular", "version": "Version 1.0",
                       "uniqueFontIdentifier": f"{FILE}-Regular-1.0", "psName": f"{FILE}-Regular",
                       "copyright": "Original lettering inspired by the PS Vita logo style. Not affiliated with Sony."})
    fb.setupOS2(sTypoAscender=900, sTypoDescender=-250, sTypoLineGap=0, usWinAscent=900, usWinDescent=250,
                sCapHeight=H, sxHeight=H, achVendID="NONE", fsType=0, fsSelection=0x40,
                ulCodePageRange1=1, ulUnicodeRange1=1)
    fb.setupPost()
    fb.setupHead(unitsPerEm=1000, created=timestampNow(), modified=timestampNow())

    ttf = OUT / f"{FILE}.ttf"
    fb.save(ttf)
    WEB_OUT.mkdir(parents=True, exist_ok=True)
    fb.font.flavor = "woff2"
    fb.font.save(WEB_OUT / f"{FILE}.woff2")
    print(f"wrote {ttf} and {WEB_OUT / (FILE + '.woff2')} ({len(GLYPHS)} glyphs)")


if __name__ == "__main__":
    main()
