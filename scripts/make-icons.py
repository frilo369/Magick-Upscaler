from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
import math

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"
LOGO = ROOT / "src" / "assets" / "logo.png"

def make_icon(size: int) -> Image.Image:
    # Supersample 4x for ultra-crisp edges
    S = size * 4
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded square dark cosmic tile (#0a0d1c -> #141936)
    pad = int(S * 0.05)
    rad = int(S * 0.23)
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)
    td.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=(13, 17, 38, 255))

    # Subtle radial glow inside tile
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = S // 2, S // 2
    for r, col in [
        (int(S * 0.42), (79, 140, 255, 55)),
        (int(S * 0.30), (139, 92, 246, 85)),
        (int(S * 0.18), (124, 196, 255, 110)),
    ]:
        gd.ellipse([cx - r, cy - r, cx + r, cy + r], fill=col)
    glow = glow.filter(ImageFilter.GaussianBlur(radius=S * 0.09))

    # Mask glow to rounded rect
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, fill=255)
    img.paste(tile, (0, 0), mask)
    img.paste(Image.alpha_composite(img, glow), (0, 0), mask)

    # Inner border ring
    bd = ImageDraw.Draw(img)
    bd.rounded_rectangle([pad, pad, S - pad, S - pad], radius=rad, outline=(120, 165, 255, 110), width=max(2, int(S * 0.018)))

    # Arcane upscale prism + 4-point star emblem
    # Outer diamond/prism
    d = ImageDraw.Draw(img)
    r_outer = S * 0.31
    # Back prism (violet)
    pts_back = [
        (cx, cy - r_outer * 1.05),
        (cx + r_outer * 0.88, cy),
        (cx, cy + r_outer * 1.05),
        (cx - r_outer * 0.88, cy),
    ]
    d.polygon(pts_back, fill=(139, 92, 246, 70), outline=(139, 92, 246, 220), width=max(2, int(S * 0.022)))

    # Main 4-point arcane star (cyan-blue to white core)
    def star_pts(r1, r2, ox=0, oy=0):
        pts = []
        for i in range(8):
            ang = i * math.pi / 4 - math.pi / 2
            rad_i = r1 if i % 2 == 0 else r2
            pts.append((cx + ox + math.cos(ang) * rad_i, cy + oy + math.sin(ang) * rad_i))
        return pts

    star_glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(star_glow).polygon(star_pts(S * 0.27, S * 0.075), fill=(79, 140, 255, 190))
    star_glow = star_glow.filter(ImageFilter.GaussianBlur(radius=S * 0.035))
    img = Image.alpha_composite(img, star_glow)

    d = ImageDraw.Draw(img)
    d.polygon(star_pts(S * 0.26, S * 0.072), fill=(124, 196, 255, 255), outline=(236, 239, 253, 255), width=max(1, int(S * 0.01)))
    d.polygon(star_pts(S * 0.16, S * 0.045), fill=(255, 255, 255, 245))

    # Small companion upscale sparkle (top-right)
    sx, sy = cx + S * 0.20, cy - S * 0.20
    pts_small = []
    for i in range(8):
        ang = i * math.pi / 4 - math.pi / 2
        rad_i = S * 0.085 if i % 2 == 0 else S * 0.022
        pts_small.append((sx + math.cos(ang) * rad_i, sy + math.sin(ang) * rad_i))
    d.polygon(pts_small, fill=(255, 217, 138, 255))

    # Upward crisp chevron arrow hint at bottom
    ay = cy + S * 0.22
    aw = S * 0.09
    ah = S * 0.055
    d.line([(cx - aw, ay + ah), (cx, ay), (cx + aw, ay + ah)], fill=(236, 239, 253, 220), width=max(2, int(S * 0.022)), joint="curve")

    return img.resize((size, size), Image.Resampling.LANCZOS)

ICONS.mkdir(parents=True, exist_ok=True)
LOGO.parent.mkdir(parents=True, exist_ok=True)

img_256 = make_icon(256)
img_128 = make_icon(128)
img_32 = make_icon(32)

img_256.save(LOGO)
img_256.save(ICONS / "128x128@2x.png")
img_128.save(ICONS / "128x128.png")
img_32.save(ICONS / "32x32.png")
img_256.save(ICONS / "icon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("Icons generated successfully.")
