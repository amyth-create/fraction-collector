"""Tile chosen stills into one contact sheet: python sheet.py out.jpg 2.35 5.15 ..."""
import sys
from PIL import Image
out, times = sys.argv[1], [float(a) for a in sys.argv[2:]]
W, H = 640, 360
rows = (len(times) + 1) // 2
sheet = Image.new("RGB", (W * 2, H * rows), "white")
for i, t in enumerate(times):
    im = Image.open(f"stills/t-{t:05.2f}.png").convert("RGB").resize((W, H), Image.LANCZOS)
    sheet.paste(im, ((i % 2) * W, (i // 2) * H))
sheet.save(out, quality=88)
