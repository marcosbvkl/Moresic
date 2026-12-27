"""Makes shell/icons: a gilded temple on a slab of marble, and the small buttons of the taskbar. Run once: python tools/assets/icons.py"""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "shell" / "icons"
OUT.mkdir(exist_ok=True)
S = 1024


def temple(size: int, simple: bool) -> Image.Image:
    """The shape as a mask. Small icons get four columns instead of six and thicker parts."""
    m = Image.new("L", (size, size))
    d, k = ImageDraw.Draw(m), size / 64
    box = lambda x0, y0, x1, y1: d.rectangle([x0 * k, y0 * k, x1 * k, y1 * k], fill=255)
    d.polygon([(8 * k, 25 * k), (32 * k, 9 * k), (56 * k, 25 * k)], fill=255)
    box(10, 27, 54, 32 if simple else 31)
    if simple:
        for x in (13, 24.5, 35.5, 46):
            box(x, 34, x + 5, 48)
        box(7, 50, 57, 56)
    else:
        for i in range(6):
            x = 12.5 + i * 7
            box(x, 34, x + 4, 47)
            box(x - .9, 32.6, x + 4.9, 34.2)
            box(x - .7, 46.4, x + 4.7, 47.8)
        box(9.5, 49, 54.5, 51.4)
        box(7, 52.4, 57, 55.4)
    return m


def gold(size: int) -> Image.Image:
    stops = [(0, (250, 226, 160)), (.38, (205, 150, 62)), (.62, (150, 98, 32)), (.8, (222, 172, 84)), (1, (140, 90, 28))]
    line = Image.new("RGB", (size * 2, 1))
    for x in range(size * 2):
        t = x / (size * 2 - 1)
        (a, ca), (b, cb) = next((p, q) for p, q in zip(stops, stops[1:]) if p[0] <= t <= q[0])
        line.putpixel((x, 0), tuple(round(i + (j - i) * (t - a) / (b - a)) for i, j in zip(ca, cb)))
    wide = line.resize((size * 2, size * 2)).rotate(-52, resample=Image.BICUBIC)
    return wide.crop((size // 2, size // 2, size // 2 + size, size // 2 + size))


def icon(simple: bool) -> Image.Image:
    stone = Image.open(ROOT / "static" / "stone" / "carrara.webp").convert("RGB")
    side = min(stone.size) * 2 // 3
    stone = stone.crop((80, 80, 80 + side, 80 + side)).resize((S, S), Image.LANCZOS)
    body = Image.new("L", (S, S))
    ImageDraw.Draw(body).rounded_rectangle([24, 24, S - 25, S - 25], 200, fill=255)
    edge = 13
    light = ImageChops.subtract(body, ImageChops.offset(body, edge, edge)).filter(ImageFilter.GaussianBlur(4))
    dark = ImageChops.subtract(body, ImageChops.offset(body, -edge, -edge)).filter(ImageFilter.GaussianBlur(6))
    face = Image.composite(Image.new("RGB", (S, S), (255, 255, 255)), stone, light)
    face = Image.composite(Image.new("RGB", (S, S), (112, 104, 96)), face, dark.point(lambda v: v * 3 // 4))
    shape = temple(S, simple)
    cast = ImageChops.offset(shape, 14, 20).filter(ImageFilter.GaussianBlur(13)).point(lambda v: v * 3 // 5)
    face = Image.composite(Image.new("RGB", (S, S), (52, 40, 28)), face, cast)
    face.paste(gold(S), mask=shape)
    rim = ImageChops.subtract(shape, ImageChops.offset(shape, 5, 5))
    face = Image.composite(Image.new("RGB", (S, S), (255, 243, 205)), face, rim.point(lambda v: v * 3 // 4))
    under = ImageChops.subtract(shape, ImageChops.offset(shape, -5, -5))
    face = Image.composite(Image.new("RGB", (S, S), (84, 50, 10)), face, under.point(lambda v: v * 2 // 3))
    face.putalpha(body)
    return face


full, plain = icon(False), icon(True)
full.resize((512, 512), Image.LANCZOS).save(OUT / "icon.png")
sizes = [256, 128, 64, 48, 32, 24, 20, 16]
frames = [(full if n >= 64 else plain).resize((n, n), Image.LANCZOS) for n in sizes]
frames[0].save(OUT / "icon.ico", sizes=[(n, n) for n in sizes], append_images=frames[1:])
plain.resize((32, 32), Image.LANCZOS).save(OUT / "tray.png")

SHAPES = {
    "play": [[(9, 5), (26, 16), (9, 27)]], "pause": [[(8, 6), (13, 6), (13, 26), (8, 26)], [(19, 6), (24, 6), (24, 26), (19, 26)]],
    "next": [[(6, 6), (20, 16), (6, 26)], [(22, 6), (26, 6), (26, 26), (22, 26)]], "prev": [[(26, 6), (12, 16), (26, 26)], [(6, 6), (10, 6), (10, 26), (6, 26)]],
}
for name, shapes in SHAPES.items():
    big = Image.new("RGBA", (256, 256), (216, 169, 83, 0))
    for points in shapes:
        ImageDraw.Draw(big).polygon([(x * 8, y * 8) for x, y in points], fill=(216, 169, 83, 255))
    big.resize((32, 32), Image.LANCZOS).save(OUT / f"{name}.png")
print("icons:", sorted(p.name for p in OUT.iterdir()))
