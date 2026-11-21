"""앱 아이콘 만들기: python tools/make_icon.py

파란 하늘 바탕에 눈이 달린 몽실몽실 구름 캐릭터와 반짝이.
- app/static/icon.svg  : 파비콘 (브라우저 탭)
- app/static/icon.ico  : 프로그램 · 트레이 · 알림 창 · 바로가기 (16~256px)
- app/static/icon-180.png : 휴대폰 홈 화면
모두 같은 좌표(64칸 기준)로 그린다. PNG/ICO 는 1024px 로 크게 그린 뒤 줄여서 작은 크기도 부드럽게.
"""
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "static"

# 64칸 기준 모양
BG_TOP, BG_BOTTOM = (22, 140, 255), (125, 200, 255)          # 하늘
CLOUD_TOP, CLOUD_BOTTOM = (255, 255, 255), (205, 228, 252)  # 구름 (아래로 갈수록 살짝 하늘빛)
EYE = (28, 30, 40)
CHEEK = (255, 150, 170)
CLOUD = [   # (중심 x, 중심 y, 반지름) 동그라미들 + 아래 납작한 몸통
    ("c", 21, 37, 10.5), ("c", 32, 28.5, 13.5), ("c", 44, 35.5, 10.5),
    ("r", 11, 34, 53, 49, 7.5),
]
EYES = [(26.5, 39, 2.9, 4.0), (37.5, 39, 2.9, 4.0)]   # (x, y, 가로 반지름, 세로 반지름)
CHEEKS = [(21.5, 44, 2.8, 1.7), (42.5, 44, 2.8, 1.7)]
SPARK = (50.5, 13.5, 6.0)   # 반짝이 (x, y, 크기)


def svg() -> str:
    shapes = []
    for s in CLOUD:
        if s[0] == "c":
            shapes.append(f'<circle cx="{s[1]}" cy="{s[2]}" r="{s[3]}"/>')
        else:
            _, x1, y1, x2, y2, r = s
            shapes.append(f'<rect x="{x1}" y="{y1}" width="{x2 - x1}" height="{y2 - y1}" rx="{r}"/>')
    cloud = "".join(shapes)
    sx, sy, sr = SPARK
    k = sr * 0.28
    spark = (f"M{sx} {sy - sr}Q{sx + k} {sy - k} {sx + sr} {sy}Q{sx + k} {sy + k} {sx} {sy + sr}"
             f"Q{sx - k} {sy + k} {sx - sr} {sy}Q{sx - k} {sy - k} {sx} {sy - sr}Z")
    eyes = "".join(f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}"/>' for x, y, rx, ry in EYES)
    shine = "".join(f'<circle cx="{x + rx * 0.35}" cy="{y - ry * 0.4}" r="{rx * 0.42}"/>' for x, y, rx, ry in EYES)
    cheeks = "".join(f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}"/>' for x, y, rx, ry in CHEEKS)
    rgb = lambda c: "#%02x%02x%02x" % c
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{rgb(BG_TOP)}"/><stop offset="1" stop-color="{rgb(BG_BOTTOM)}"/></linearGradient>
    <linearGradient id="cloud" gradientUnits="userSpaceOnUse" x1="0" y1="20" x2="0" y2="49"><stop offset="0.35" stop-color="{rgb(CLOUD_TOP)}"/><stop offset="1" stop-color="{rgb(CLOUD_BOTTOM)}"/></linearGradient>
    <filter id="shadow" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#0b4fa8" flood-opacity="0.35"/></filter>
  </defs>
  <rect width="64" height="64" rx="15" fill="url(#sky)"/>
  <g fill="url(#cloud)" filter="url(#shadow)">{cloud}</g>
  <g fill="{rgb(CHEEK)}" opacity="0.55">{cheeks}</g>
  <g fill="{rgb(EYE)}">{eyes}</g>
  <g fill="#fff">{shine}</g>
  <path d="{spark}" fill="#fff"/>
</svg>
'''


def vgrad(size, top, bottom, y0=0.0, y1=1.0):
    """세로 그라데이션 (y0~y1 사이에서 top→bottom)."""
    g = Image.new("RGBA", (1, 256))
    for i in range(256):
        t = min(1.0, max(0.0, (i / 255 - y0) / max(1e-6, y1 - y0)))
        g.putpixel((0, i), tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
    return g.resize((size, size), Image.BILINEAR)


def draw(size: int = 1024) -> Image.Image:
    k = size / 64
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # 하늘 바탕 (둥근 네모)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=15 * k, fill=255)
    im.paste(vgrad(size, BG_TOP, BG_BOTTOM), (0, 0), mask)
    # 구름 모양
    cm = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(cm)
    for s in CLOUD:
        if s[0] == "c":
            _, x, y, r = s
            d.ellipse(((x - r) * k, (y - r) * k, (x + r) * k, (y + r) * k), fill=255)
        else:
            _, x1, y1, x2, y2, r = s
            d.rounded_rectangle((x1 * k, y1 * k, x2 * k, y2 * k), radius=r * k, fill=255)
    # 그림자 (아래로 살짝, 흐리게)
    sh = cm.filter(ImageFilter.GaussianBlur(2 * k))
    sh = ImageChops.offset(sh, 0, round(2 * k)).point(lambda v: v * 0.35)
    shadow = Image.new("RGBA", (size, size), (11, 79, 168, 255))
    im.paste(shadow, (0, 0), ImageChops.multiply(sh, mask))
    # 구름 (위는 하양, 아래는 하늘빛)
    im.paste(vgrad(size, CLOUD_TOP, CLOUD_BOTTOM, 20 / 64 + 0.35 * 29 / 64, 49 / 64), (0, 0), cm)
    d = ImageDraw.Draw(im, "RGBA")
    # 볼
    for x, y, rx, ry in CHEEKS:
        d.ellipse(((x - rx) * k, (y - ry) * k, (x + rx) * k, (y + ry) * k), fill=CHEEK + (140,))
    # 눈 + 반짝
    for x, y, rx, ry in EYES:
        d.ellipse(((x - rx) * k, (y - ry) * k, (x + rx) * k, (y + ry) * k), fill=EYE + (255,))
        hx, hy, hr = x + rx * 0.35, y - ry * 0.4, rx * 0.42
        d.ellipse(((hx - hr) * k, (hy - hr) * k, (hx + hr) * k, (hy + hr) * k), fill=(255, 255, 255, 255))
    # 반짝이 (네 갈래 별)
    sx, sy, sr = SPARK
    pts = []
    import math
    for i in range(64):
        a = i / 64 * 2 * math.pi
        r = sr * (abs(math.cos(a)) ** 3 + abs(math.sin(a)) ** 3) ** 1.6   # 오목한 네 갈래
        pts.append(((sx + r * math.cos(a)) * k, (sy + r * math.sin(a)) * k))
    d.polygon(pts, fill=(255, 255, 255, 255))
    return im


def main():
    (STATIC / "icon.svg").write_text(svg(), encoding="utf-8")
    big = draw()
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    frames = [big.resize((s, s), Image.LANCZOS) for s in sizes]
    frames[-1].save(STATIC / "icon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=frames[:-1])
    big.resize((180, 180), Image.LANCZOS).save(STATIC / "icon-180.png")
    big.resize((512, 512), Image.LANCZOS).save(ROOT / "build" / "icon-preview.png") if (ROOT / "build").is_dir() else None
    print("만들었습니다: icon.svg · icon.ico · icon-180.png")


if __name__ == "__main__":
    main()
