# 卡面

《狼人杀十子棋》32 种卡牌的卡面图，按 `卡牌.xlsx` 生成。

## 成品

- `cards/01-commoner.png` … `cards/32-crow.png`：32 张卡面，750×1050（5:7，300dpi）
- `cards/preview.png`：8×4 总览图
- `cards/index.html`：可筛选的图鉴（直接双击打开）
- `cards/manifest.json`：文件名、卡名、类别、牌堆张数、描述

## 风格

深色卡面 + 实心类别圆盘（术＝蓝、义＝绿、贪＝红），圆内是**白色连续描边**的半身线稿：
只画轮廓和五官，不做填充和排线。人物造型为原创，参考中式暗黑幻想人物立绘的气质。

## 重新生成

```powershell
python art/generate_cards.py            # 全部
python art/generate_cards.py 狼人 女巫   # 只生成指定卡牌
```

依赖：Python 3.10+、Pillow、numpy、openpyxl，以及 Windows 自带的
`NotoSerifSC-VF.ttf` / `NotoSansSC-VF.ttf` 字体。

- 卡牌数据：根目录 `卡牌.xlsx`
- 绘制逻辑：`generate_cards.py` 里的 `HEAD` 注册表，一张牌一个函数
- 输出目录：`art/cards/`
