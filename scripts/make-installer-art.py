from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
BG = ROOT / "src" / "assets" / "bg" / "cozy-room.webp"
LOGO = ROOT / "src" / "assets" / "logo.png"
OUT = ROOT / "src-tauri" / "installer"
OUT.mkdir(parents=True, exist_ok=True)

bg_src = Image.open(BG).convert("RGBA")
logo_src = Image.open(LOGO).convert("RGBA")

# 1. Sidebar BMP: 164 x 314 (24-bit RGB BMP)
W, H = 164, 314
# Crop center-left cosmic slice of cozy-room
scale = max(W / bg_src.width, H / bg_src.height)
bw, bh = int(bg_src.width * scale), int(bg_src.height * scale)
bg_resized = bg_src.resize((bw, bh), Image.Resampling.LANCZOS)
cx, cy = bw // 2, bh // 2
sidebar = bg_resized.crop((cx - W // 2, cy - H // 2, cx - W // 2 + W, cy - H // 2 + H)).filter(ImageFilter.GaussianBlur(3))

# Deep Cozy Night gradient overlay
overlay = Image.new("RGBA", (W, H), (10, 13, 28, 175))
sidebar = Image.alpha_composite(sidebar, overlay)

# Subtle accent glow at top
glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([18, 22, 146, 150], fill=(79, 140, 255, 65))
gd.ellipse([36, 42, 128, 134], fill=(139, 92, 246, 80))
glow = glow.filter(ImageFilter.GaussianBlur(18))
sidebar = Image.alpha_composite(sidebar, glow)

# Paste Magick Upscaler emblem
emblem = logo_src.resize((74, 74), Image.Resampling.LANCZOS)
sidebar.paste(emblem, ((W - 74) // 2, 46), emblem)

# Subtle bottom accent bar
bd = ImageDraw.Draw(sidebar)
bd.rectangle([20, H - 24, W - 20, H - 22], fill=(79, 140, 255, 210))
sidebar.convert("RGB").save(OUT / "sidebar.bmp", format="BMP")

# 2. Header BMP: 150 x 57 (24-bit RGB BMP)
HW, HH = 150, 57
header = Image.new("RGBA", (HW, HH), (13, 17, 38, 255))
hd_glow = Image.new("RGBA", (HW, HH), (0, 0, 0, 0))
hgd = ImageDraw.Draw(hd_glow)
hgd.ellipse([90, -10, 165, 65], fill=(79, 140, 255, 70))
hgd.ellipse([105, 5, 160, 55], fill=(139, 92, 246, 80))
hd_glow = hd_glow.filter(ImageFilter.GaussianBlur(12))
header = Image.alpha_composite(header, hd_glow)
mini = logo_src.resize((38, 38), Image.Resampling.LANCZOS)
header.paste(mini, (HW - 48, (HH - 38) // 2), mini)
header.convert("RGB").save(OUT / "header.bmp", format="BMP")

print("Installer BMP artwork created:", OUT / "sidebar.bmp", OUT / "header.bmp")
