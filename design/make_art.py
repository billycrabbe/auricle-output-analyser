# Output Analyser icon (1024 square) and store thumbnail (1600x1200), in the same style as
# Audio Aligner's (auricle-audio-aligner/design): the shared auricle mesh background, the mark,
# Host Grotesk + Geist Mono type. Colours are Heliopause's (the panel uses the Heliopause look).
#   python3 design/make_art.py            -> icon.png and screenshot.png next to manifest.json
import os, sys, math, random
from PIL import Image, ImageDraw, ImageFont, ImageFilter
sys.path.insert(0, os.path.expanduser("~/Developer/GitHub/auricle-release/branding"))
import make_backgrounds as mb

SIGNAL, DEEP = "#ffd66e", "#4a3510"
GOLD = (255, 214, 110)
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def song(n, seed=5):
    """A made-up song's peak envelope, 0..1: intro, verse, chorus, verse, big chorus, outro."""
    r = random.Random(seed)
    sections = [(0.00, 0.30), (0.10, 0.48), (0.30, 0.82), (0.44, 0.52), (0.58, 0.95), (0.84, 0.40), (1.01, 0)]
    out = []
    for i in range(n):
        t = i / (n - 1)
        lvl = next(l for (s, l), (e, _) in zip(sections, sections[1:]) if s <= t < e)
        beat = 0.82 + 0.18 * abs(math.sin(math.pi * t * 64))
        out.append(max(0.04, min(1.0, lvl * beat + r.uniform(-0.05, 0.05))))
    return out

def mark(h):
    _, m = mb.inno_small("analyser", SIGNAL, DEEP, 55, 55)
    return m.resize((int(m.width * h / m.height), h), Image.LANCZOS)

def envelope(ld, x0, x1, mid, amp, v, line_w, fill_a=70):
    n = len(v)
    top = [(x0 + (x1 - x0) * i / (n - 1), mid - v[i] * amp) for i in range(n)]
    bot = [(x, 2 * mid - y) for x, y in top]
    ld.polygon(top + bot[::-1], fill=GOLD + (fill_a,))
    # the RMS body, darker and inside the peaks
    body = [(x, mid - (mid - y) * 0.42) for x, y in top]
    ld.polygon(body + [(x, 2 * mid - y) for x, y in body][::-1], fill=(255, 190, 80, 150))
    ld.line(top, fill=GOLD + (255,), width=line_w, joint="curve")
    ld.line(bot, fill=GOLD + (255,), width=line_w, joint="curve")

def icon(N, out):
    S = 2; w = h = N * S
    img = mb.mesh(w, h, mb.hexrgb(SIGNAL), mb.hexrgb(DEEP), "output-analyser-icon").convert("RGBA")
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0)); ld = ImageDraw.Draw(lay)
    mid = int(h * 0.47); amp = h * 0.25
    x0, x1 = int(w * 0.10), int(w * 0.72)
    # true-peak ceiling
    for y in (mid - amp * 1.08, mid + amp * 1.08):
        ld.line([(x0, y), (int(w * 0.90), y)], fill=(255, 240, 200, 150), width=5)
    envelope(ld, x0, x1, mid, amp, song(70), 10)
    # L/R peak meters on the right, the right one touching the ceiling
    bw, gap = int(w * 0.055), int(w * 0.03)
    for k, lvl in enumerate((0.82, 0.97)):
        bx = int(w * 0.90) - bw - (1 - k) * (bw + gap)
        ytop, ybot = mid - amp * 1.08, mid + amp * 1.08
        ld.rounded_rectangle([bx, ytop, bx + bw, ybot], radius=10, fill=(8, 9, 11, 170))
        ld.rounded_rectangle([bx, ybot - (ybot - ytop) * lvl, bx + bw, ybot], radius=10, fill=GOLD + (255,))
    img.alpha_composite(lay.filter(ImageFilter.GaussianBlur(14))); img.alpha_composite(lay)
    mh = int(h * 0.10); m = mark(mh); pad = int(w * 0.10)
    img.alpha_composite(m, (pad, h - pad - mh))
    img.convert("RGB").resize((N, N), Image.LANCZOS).save(out)

def thumbnail(W, H, out):
    S = 2; w, h = W * S, H * S
    img = mb.mesh(w, h, mb.hexrgb(SIGNAL), mb.hexrgb(DEEP), "output-analyser").convert("RGBA")
    pad = int(min(w, h) * 0.09)
    mh = int(h * 0.085); img.alpha_composite(mark(mh), (pad, pad))
    fm = ImageFont.truetype(mb.MONO, int(h * 0.032)); d = ImageDraw.Draw(img)
    tag = "LUNA ADD ON"
    d.text((w - pad - fm.getlength(tag), pad + (mh - fm.size) // 2), tag, font=fm, fill=(255, 255, 255, 210))
    top, bot = pad + mh + int(h * 0.07), int(h * 0.60); mid = (top + bot) // 2; amp = (bot - top) * 0.32
    x0, x1 = pad, w - pad
    lay = Image.new("RGBA", (w, h), (0, 0, 0, 0)); ld = ImageDraw.Draw(lay)
    ld.rounded_rectangle([x0, top - int(h * 0.02), x1, bot + int(h * 0.02)], radius=int(h * 0.025),
                         fill=(8, 9, 11, 165), outline=(255, 255, 255, 40), width=2)
    for k in range(1, 12):
        gx = x0 + (x1 - x0) * k / 12
        ld.line([(gx, top), (gx, bot)], fill=(255, 255, 255, 16), width=2)
    for y in (mid - amp * 1.12, mid + amp * 1.12):
        ld.line([(x0 + 24, y), (x1 - 24, y)], fill=(255, 240, 200, 120), width=3)
    envelope(ld, x0 + 30, x1 - 30, mid, amp, song(160), 4, 60)
    img.alpha_composite(lay.filter(ImageFilter.GaussianBlur(10))); img.alpha_composite(lay)
    d = ImageDraw.Draw(img)
    # readout pills like the panel's: true peak and integrated
    fp = ImageFont.truetype(mb.MONO, int(h * 0.030))
    for text, px in (("TP -1.0 dBTP", x0 + 40), ("-14.0 LUFS", None)):
        tw = fp.getlength(text); bx = px if px is not None else x1 - 40 - tw - 40
        by = top + 4
        d.rounded_rectangle([bx, by, bx + tw + 40, by + fp.size + 24], radius=14,
                            fill=(8, 9, 11, 220), outline=(255, 214, 110, 110), width=2)
        d.text((bx + 20, by + 10), text, font=fp, fill=GOLD)
    name = "Output Analyser"; size = int(h * 0.17)
    while ImageFont.truetype(mb.GROTESK, size).getlength(name) > w - 2 * pad: size -= 2
    fn = ImageFont.truetype(mb.GROTESK, size); ft = ImageFont.truetype(mb.MONO, int(h * 0.042))
    ky = h - pad - ft.size; ny = ky - int(size * 1.22)
    d.text((pad, ny), name, font=fn, fill=(255, 255, 255))
    d.text((pad, ky), "LOUDNESS & TRUE PEAK OF MAIN", font=ft, fill=(242, 242, 240))
    img.convert("RGB").resize((W, H), Image.LANCZOS).save(out)

if __name__ == "__main__":
    icon(1024, os.path.join(HERE, "icon.png"))
    thumbnail(1600, 1200, os.path.join(HERE, "screenshot.png"))
