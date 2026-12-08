from pathlib import Path

p = Path(r"D:\狼人杀十字棋\art\generate_cards.py")
src = p.read_text(encoding="utf-8")
helpers = Path(r"D:\狼人杀十字棋\art\_portrait_helpers.py").read_text(encoding="utf-8")
samples = Path(r"D:\狼人杀十字棋\art\_sample_heads.py").read_text(encoding="utf-8")

marker = '@head("commoner")'
print("marker in src:", marker in src, repr(marker))
assert marker in src

src = src.replace(marker, helpers + "\n" + marker, 1)

# 先删掉旧的 commoner / witch / knight 三个函数
for cid in ("commoner", "witch", "knight"):
    start = src.index(f'@head("{cid}")')
    nxt = src.index("@head(", start + 5)
    src = src[:start] + src[nxt:]

marker = '@head("commoner")'
src = src.replace(marker, samples + marker, 1)
p.write_text(src, encoding="utf-8")
print("ok")
