from pathlib import Path

p = Path(r"D:\狼人杀十字棋\art\generate_cards.py")
src = p.read_text(encoding="utf-8")
samples = Path(r"D:\狼人杀十字棋\art\_sample_heads.py").read_text(encoding="utf-8")

marker = '@head("oldRogue")'
print("marker found:", marker in src)
assert marker in src
src = src.replace(marker, samples + marker, 1)
p.write_text(src, encoding="utf-8")
print("inserted", len(samples), "chars")
