# -*- coding: utf-8 -*-
"""把 art/cards 下的卡面压成网页用的 WebP（5:7）。"""
import json
import pathlib
import sys

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "art" / "cards"
OUT = ROOT / "public" / "cards"
OUT.mkdir(parents=True, exist_ok=True)

WIDTH, HEIGHT = 240, 336

manifest = json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))
total = 0
for item in manifest:
    src = SRC / item["file"]
    if not src.exists():
        print("missing", src)
        continue
    img = Image.open(src).convert("RGB")
    img = img.resize((WIDTH, HEIGHT), Image.LANCZOS)
    dst = OUT / f"{item['id']}.webp"
    img.save(dst, "WEBP", quality=82, method=6)
    total += dst.stat().st_size

print(f"{len(manifest)} 张，合计 {total/1024/1024:.2f} MB")
