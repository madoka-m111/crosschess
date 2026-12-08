#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成《十字棋》32 张卡牌的卡面。

极简版：卡名 + 一个实心圆，圆内是符合卡名的头部浅色线稿。
数据源：项目根目录 卡牌.xlsx。

用法：
    python art/generate_cards.py            # 全部重新生成
    python art/generate_cards.py 狼人 女巫   # 只生成指定卡牌
"""
from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from pathlib import Path

import numpy as np
import openpyxl
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(__file__).resolve().parent / "cards"

SERIF = r"C:\Windows\Fonts\NotoSerifSC-VF.ttf"
SANS = r"C:\Windows\Fonts\NotoSansSC-VF.ttf"

W, H = 750, 1050
K = 2
W2, H2 = W * K, H * K

# ---------------------------------------------------------------- 配色
GOLD = (214, 172, 96)
GOLD_LIGHT = (246, 230, 192)
IVORY = (243, 233, 214)
PALE = (238, 228, 208)

# 圆盘用色：偏暗、偏灰，浅色线稿才显得“很淡”
THEMES = {
    "shu": dict(key="shu", name="术", disc=(48, 80, 126), glow=(80, 120, 186), line=(224, 232, 246)),
    "yi":  dict(key="yi", name="义", disc=(52, 98, 70), glow=(90, 158, 112), line=(226, 240, 222)),
    "tan": dict(key="tan", name="贪", disc=(120, 52, 50), glow=(178, 84, 78), line=(246, 226, 214)),
}

IDS = {
    "平民": "commoner", "老流氓": "oldRogue", "预言家": "seer", "女巫": "witch",
    "守卫": "guard", "猎人": "hunter", "白痴": "idiot", "骑士": "knight",
    "摄梦人": "dreamweaver", "猎魔人": "demonHunter", "狼人": "werewolf",
    "狼王": "wolfKing", "白狼王": "whiteWolfKing", "狼美人": "wolfBeauty",
    "噩梦之影": "nightmare", "恶灵骑士": "undeadKnight", "奇迹商人": "miracleMerchant",
    "盗贼": "thief", "定序王子": "prince", "蚀时狼妃": "timeWolf",
    "纯白之女": "whiteLady", "狼巫": "wolfWitch", "炸弹人": "bomber",
    "野孩子": "wildChild", "暗恋者": "secretAdmirer", "守墓人": "gravedigger",
    "石像鬼": "gargoyle", "丘比特": "cupid", "咒狐": "foxSpirit",
    "血月使徒": "bloodMoon", "魔术师": "magician", "乌鸦": "crow",
}


# ---------------------------------------------------------------- 字体
@lru_cache(maxsize=None)
def F(size: float, weight: str = "Regular", serif: bool = True) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(SERIF if serif else SANS, max(1, int(round(size * K))))
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def text_w(s: str, f: ImageFont.FreeTypeFont) -> float:
    return f.getlength(s) / K


# ---------------------------------------------------------------- 画笔
class Pen:
    def __init__(self, img: Image.Image):
        self.img = img
        self.d = ImageDraw.Draw(img, "RGBA")

    def line(self, pts, fill, width=1.0, joint="curve"):
        self.d.line([(x * K, y * K) for x, y in pts], fill=fill,
                    width=max(1, int(round(width * K))), joint=joint)

    def rect(self, box, fill=None, outline=None, width=1.0, radius=0.0):
        b = [v * K for v in box]
        if radius:
            self.d.rounded_rectangle(b, radius=radius * K, fill=fill, outline=outline,
                                     width=max(1, int(round(width * K))))
        else:
            self.d.rectangle(b, fill=fill, outline=outline,
                             width=max(1, int(round(width * K))))

    def circle(self, cx, cy, r, fill=None, outline=None, width=1.0):
        self.d.ellipse([(cx - r) * K, (cy - r) * K, (cx + r) * K, (cy + r) * K],
                       fill=fill, outline=outline, width=max(1, int(round(width * K))))

    def ellipse(self, cx, cy, rx, ry, fill=None, outline=None, width=1.0):
        self.d.ellipse([(cx - rx) * K, (cy - ry) * K, (cx + rx) * K, (cy + ry) * K],
                       fill=fill, outline=outline, width=max(1, int(round(width * K))))

    def arc(self, cx, cy, rx, ry, start, end, fill, width=1.0):
        self.d.arc([(cx - rx) * K, (cy - ry) * K, (cx + rx) * K, (cy + ry) * K],
                   start=start, end=end, fill=fill,
                   width=max(1, int(round(width * K))))

    def diamond(self, cx, cy, r, fill=None, outline=None, width=1.0):
        self.line([(cx, cy - r), (cx + r * .72, cy), (cx, cy + r), (cx - r * .72, cy), (cx, cy - r)],
                  outline if outline else fill, width)

    def text(self, x, y, s, size, weight="Regular", fill=IVORY, anchor="lm",
             tracking=0.0, stroke=0.0, stroke_fill=(0, 0, 0, 255)):
        f = F(size, weight)
        if not tracking:
            self.d.text((x * K, y * K), s, font=f, fill=fill, anchor=anchor,
                        stroke_width=int(round(stroke * K)), stroke_fill=stroke_fill)
            return
        widths = [f.getlength(ch) / K for ch in s]
        total = sum(widths) + tracking * (len(s) - 1)
        h, v = anchor[0], anchor[1] if len(anchor) > 1 else "m"
        cx = x - total / 2 if h == "m" else (x - total if h == "r" else x)
        for ch, w in zip(s, widths):
            self.d.text((cx * K, y * K), ch, font=f, fill=fill, anchor="l" + v,
                        stroke_width=int(round(stroke * K)), stroke_fill=stroke_fill)
            cx += w + tracking


# ---------------------------------------------------------------- 合成工具
def gradient_rgba(size, stops):
    h, w = size[1], size[0]
    pos = [p for p, _ in stops]
    arr = np.zeros((h, 3), dtype=np.float32)
    t = np.linspace(0, 1, h, dtype=np.float32)
    for c in range(3):
        arr[:, c] = np.interp(t, pos, [tuple(col)[c] for _, col in stops])
    arr = np.repeat(arr[:, None, :], w, axis=1)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).convert("RGB")


def overlay(img, mask, color, alpha=1.0):
    if isinstance(color, Image.Image):
        src = color.convert("RGB")
    else:
        src = Image.new("RGB", img.size, tuple(color)[:3])
    m = mask if alpha == 1.0 else mask.point(lambda v: int(v * alpha))
    img.paste(src, (0, 0), m)


def glow(img, mask, color, radius, alpha):
    overlay(img, mask.filter(ImageFilter.GaussianBlur(radius * K)), color, alpha)


def text_mask(s, size, weight, tracking, cx, cy):
    f = F(size, weight)
    widths = [f.getlength(ch) / K for ch in s]
    total = sum(widths) + tracking * (len(s) - 1)
    x = cx - total / 2
    mask = Image.new("L", (W2, H2), 0)
    d = ImageDraw.Draw(mask)
    for ch, w in zip(s, widths):
        d.text((x * K, cy * K), ch, font=f, fill=255, anchor="lm")
        x += w + tracking
    return mask


# ---------------------------------------------------------------- 背景
def make_bg(theme, idx):
    rng = np.random.default_rng(1000 + idx)
    yy, xx = np.mgrid[0:H2, 0:W2].astype(np.float32)
    x = xx / (W2 - 1)
    y = yy / (H2 - 1)

    top = np.array([24, 20, 16], dtype=np.float32)
    bot = np.array([8, 7, 6], dtype=np.float32)
    t = np.clip(y * 1.1, 0, 1)[..., None]
    base = top * (1 - t) + bot * t

    # 圆盘后方的微弱色晕
    d = np.sqrt(((x - 0.5) / 0.55) ** 2 + ((y - 0.56) / 0.42) ** 2)
    base += np.array(theme["glow"], dtype=np.float32) * (np.clip(1 - d, 0, 1) ** 2.4)[..., None] * 0.13

    # 暗角
    v = np.clip(1 - (((x - 0.5) / 0.80) ** 2 + ((y - 0.52) / 0.80) ** 2), 0, 1) ** 0.5
    base *= (0.58 + 0.42 * v)[..., None]

    # 细颗粒
    base += rng.normal(0, 2.2, (H2, W2, 1))

    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).convert("RGB")


# ---------------------------------------------------------------- 圆盘
CX, CY, R = 375, 590, 248


def draw_disc(p, img, theme, idx):
    disc = Image.new("L", (W2, H2), 0)
    ImageDraw.Draw(disc).ellipse([(CX - R) * K, (CY - R) * K, (CX + R) * K, (CY + R) * K], fill=255)

    glow(img, disc, theme["glow"], 26, 0.16)
    overlay(img, disc, theme["disc"])

    # 左上柔光，让实心圆不那么平
    hl = Image.new("L", (W2, H2), 0)
    ImageDraw.Draw(hl).ellipse([(CX - 175) * K, (CY - 195) * K, (CX + 105) * K, (CY + 85) * K], fill=255)
    hl = hl.filter(ImageFilter.GaussianBlur(70 * K))
    hl = ImageChops.multiply(hl, disc)
    overlay(img, hl, (255, 255, 255), 0.055)

    # 边缘压暗
    edge = Image.new("L", (W2, H2), 0)
    ImageDraw.Draw(edge).ellipse([(CX - R) * K, (CY - R) * K, (CX + R) * K, (CY + R) * K],
                                 outline=255, width=18 * K)
    edge = edge.filter(ImageFilter.GaussianBlur(9 * K))
    overlay(img, ImageChops.multiply(edge, disc), (0, 0, 0), 0.20)

    # 细颗粒
    rng = np.random.default_rng(500 + idx)
    noise = rng.normal(0, 1, (H2 // 6, W2 // 6))
    noise_img = Image.fromarray(np.clip(noise * 40 + 128, 0, 255).astype(np.uint8)).resize((W2, H2), Image.BILINEAR)
    noise_mask = ImageChops.multiply(noise_img, disc)
    overlay(img, noise_mask, (128, 128, 128), 0.05)

    # 圆边
    p.circle(CX, CY, R, outline=(*theme["line"], 46), width=1.3)
    p.circle(CX, CY, R - 7, outline=(*theme["line"], 20), width=0.8)


# ---------------------------------------------------------------- 头部线稿
HEAD = {}


def head(name):
    def deco(fn):
        HEAD[name] = fn
        return fn
    return deco


class Sigil:
    """归一化坐标（半径 R=158）的线稿笔。"""

    def __init__(self, layer, cx, cy, r):
        self.d = ImageDraw.Draw(layer)
        self.cx, self.cy, self.r = cx, cy, r

    def _p(self, pts):
        return [((self.cx + x * self.r) * K, (self.cy + y * self.r) * K) for x, y in pts]

    def _xy(self, x, y):
        return ((self.cx + x * self.r) * K, (self.cy + y * self.r) * K)

    def line(self, pts, w=0.024):
        self.d.line(self._p(pts), fill=255, width=max(1, int(w * self.r * K)), joint="curve")

    def curve(self, pts, w=0.024, closed=False):
        p = list(pts) + ([pts[0]] if closed else [])
        self.line(p, w)

    def circle(self, x, y, r, w=0.02):
        cx, cy = self._xy(x, y)
        rr = r * self.r * K
        self.d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=255,
                       width=max(1, int(w * self.r * K)))

    def dot(self, x, y, r=0.015):
        cx, cy = self._xy(x, y)
        rr = r * self.r * K
        self.d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=255)

    def arc(self, x, y, rx, ry, a0, a1, w=0.02):
        cx, cy = self._xy(x, y)
        self.d.arc([(cx - rx * self.r * K), (cy - ry * self.r * K),
                    (cx + rx * self.r * K), (cy + ry * self.r * K)],
                   a0, a1, fill=255, width=max(1, int(w * self.r * K)))

    def ring(self, x, y, r, w=0.02):
        cx, cy = self._xy(x, y)
        rr = r * self.r * K
        self.d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=255,
                       width=max(1, int(w * self.r * K)))

    def diamond(self, x, y, r, w=0.01):
        self.curve([(x, y - r), (x + r * 0.72, y), (x, y + r), (x - r * 0.72, y)], w, closed=True)


# ---------------------------------------------------------------- 线稿头像（白色连续描边）
# 轮廓全部为连续路径，只有白色描边、没有填充和碎线。

SHOULDER_L = [(-0.15, 0.56), (-0.34, 0.68), (-0.50, 0.80), (-0.62, 0.98), (-0.68, 1.24)]
SHOULDER_R = [(0.15, 0.56), (0.34, 0.68), (0.50, 0.80), (0.62, 0.98), (0.68, 1.24)]
NECK_L = [(-0.13, 0.33), (-0.14, 0.45), (-0.15, 0.56)]
NECK_R = [(0.13, 0.33), (0.14, 0.45), (0.15, 0.56)]

HEAD_SHORT = [(-0.19, 0.29), (-0.245, 0.12), (-0.255, -0.10), (-0.235, -0.30),
              (-0.28, -0.42), (-0.20, -0.56), (-0.06, -0.62), (0.10, -0.61),
              (0.22, -0.53), (0.255, -0.38), (0.235, -0.30), (0.255, -0.10),
              (0.245, 0.12), (0.19, 0.29), (0.10, 0.335), (0, 0.345), (-0.10, 0.335)]
HEAD_FACE = [(-0.19, 0.29), (-0.245, 0.12), (-0.255, -0.10), (-0.235, -0.30),
             (0.235, -0.30), (0.255, -0.10), (0.245, 0.12), (0.19, 0.29),
             (0.10, 0.335), (0, 0.345), (-0.10, 0.335)]
HEAD_LONG = [(-0.19, 0.29), (-0.245, 0.12), (-0.255, -0.10), (-0.235, -0.30),
             (-0.15, -0.375), (-0.02, -0.34), (0.10, -0.39), (0.235, -0.30),
             (0.255, -0.10), (0.245, 0.12), (0.19, 0.29),
             (0.10, 0.335), (0, 0.345), (-0.10, 0.335)]

HAIR_MASS = [
    (-0.235, -0.30), (-0.30, -0.44), (-0.20, -0.60), (-0.04, -0.67), (0.12, -0.63),
    (0.27, -0.50), (0.235, -0.30), (0.35, -0.08), (0.37, 0.20), (0.39, 0.48), (0.44, 0.80),
    (0.33, 0.78), (0.31, 0.46), (0.29, 0.12), (0.265, -0.14),
    (0.16, -0.33), (0.02, -0.385), (-0.14, -0.33),
    (-0.265, -0.14), (-0.29, 0.12), (-0.31, 0.46), (-0.33, 0.78),
    (-0.44, 0.80), (-0.39, 0.48), (-0.37, 0.20), (-0.35, -0.08),
]


def bust_short(s, w=0.019):
    s.curve(HEAD_SHORT, w, closed=True)
    s.curve(NECK_L, w)
    s.curve(NECK_R, w)
    s.curve(SHOULDER_L, w)
    s.curve(SHOULDER_R, w)


def bust_face(s, w=0.019):
    s.curve(HEAD_FACE, w, closed=True)
    s.curve(NECK_L, w)
    s.curve(NECK_R, w)
    s.curve(SHOULDER_L, w)
    s.curve(SHOULDER_R, w)


def bust_long(s, w=0.019):
    s.curve(HAIR_MASS, w, closed=True)
    s.curve(HEAD_LONG, w, closed=True)
    s.curve(NECK_L, w)
    s.curve(NECK_R, w)
    s.curve(SHOULDER_L, w)
    s.curve(SHOULDER_R, w)


def face_features(s, w=0.012, eyes="open", brows="calm", mouth="calm"):
    for x in (-0.115, 0.115):
        if eyes == "closed":
            s.arc(x, -0.065, 0.086, 0.030, 8, 172, w)
        else:
            s.curve([(x - 0.088, -0.048), (x - 0.020, -0.112), (x + 0.082, -0.054),
                     (x + 0.005, -0.018)], w * 0.9, closed=True)
            s.dot(x, -0.070, 0.012)
    for sx in (-1, 1):
        x = sx * 0.118
        if brows == "angry":
            s.curve([(x - 0.082, -0.178), (x + 0.004, -0.158), (x + 0.078, -0.138)], w * 1.05)
        elif brows == "sad":
            s.curve([(x - 0.082, -0.148), (x + 0.004, -0.172), (x + 0.078, -0.170)], w * 1.05)
        else:
            s.curve([(x - 0.084, -0.150), (x + 0.002, -0.174), (x + 0.078, -0.158)], w * 1.05)
    # 鼻子：一笔连成
    s.curve([(0, -0.060), (-0.012, 0.045), (-0.042, 0.078), (-0.004, 0.086), (0.022, 0.074)], w * 0.9)
    # 嘴
    if mouth == "smile":
        s.curve([(-0.068, 0.178), (-0.035, 0.205), (0, 0.188), (0.035, 0.205), (0.068, 0.178)], w * 0.95)
        s.curve([(-0.050, 0.178), (0, 0.168), (0.050, 0.178)], w * 0.7)
    elif mouth == "smirk":
        s.curve([(-0.062, 0.188), (0, 0.180), (0.066, 0.198)], w * 0.95)
    elif mouth == "firm":
        s.curve([(-0.060, 0.185), (0, 0.192), (0.060, 0.180)], w * 0.95)
    else:
        s.curve([(-0.058, 0.188), (0, 0.196), (0.058, 0.188)], w * 0.9)
        s.curve([(-0.042, 0.208), (0, 0.218), (0.042, 0.208)], w * 0.75)


def robe_collar(s, w=0.014, neck=0.55):
    s.curve([(-0.18, neck), (-0.09, neck + 0.10), (0, neck + 0.13),
             (0.09, neck + 0.10), (0.18, neck)], w)
    s.curve([(-0.18, neck + 0.02), (-0.08, neck + 0.11), (0, neck + 0.145),
             (0.08, neck + 0.11), (0.18, neck + 0.02)], w * 0.7)


def armor_collar(s, w=0.014, neck=0.53, neck_top=0.30):
    s.curve([(-0.12, neck_top), (-0.15, 0.40), (-0.18, neck)], w)
    s.curve([(0.12, neck_top), (0.15, 0.40), (0.18, neck)], w)
    s.curve([(-0.18, neck), (-0.09, neck + 0.10), (0, neck + 0.13),
             (0.09, neck + 0.10), (0.18, neck)], w)
    for sx in (-1, 1):
        s.curve([(sx * 0.18, neck + 0.02), (sx * 0.38, neck + 0.08),
                 (sx * 0.52, neck + 0.24), (sx * 0.58, neck + 0.44)], w)
    s.curve([(-0.28, neck + 0.30), (0, neck + 0.38), (0.28, neck + 0.30)], w * 0.7)


def hood(s, w=0.019, peak=-0.72, drape=0.94):
    s.curve([(-0.52, drape), (-0.50, 0.40), (-0.46, -0.10), (-0.36, -0.46), (-0.18, -0.64),
             (0, peak), (0.18, -0.64), (0.36, -0.46), (0.46, -0.10), (0.50, 0.40), (0.52, drape)], w)
    s.curve([(-0.34, 0.26), (-0.40, -0.02), (-0.37, -0.30), (-0.24, -0.47), (-0.08, -0.54),
             (0.08, -0.54), (0.24, -0.47), (0.37, -0.30), (0.40, -0.02), (0.34, 0.26)], w * 0.9)


def veil(s, w=0.019):
    s.curve([(-0.50, 1.00), (-0.46, 0.40), (-0.40, -0.20), (-0.26, -0.50), (-0.08, -0.62),
             (0.08, -0.62), (0.26, -0.50), (0.40, -0.20), (0.46, 0.40), (0.50, 1.00)], w)
    s.curve([(-0.40, 0.30), (-0.30, 0.46), (-0.24, 0.72)], w * 0.7)
    s.curve([(0.40, 0.30), (0.30, 0.46), (0.24, 0.72)], w * 0.7)


def hat_witch(s, w=0.018):
    # 帽檐 + 帽筒一笔围合
    s.curve([(-0.48, -0.30), (-0.24, -0.35), (0, -0.36), (0.24, -0.35), (0.48, -0.30),
             (0.28, -0.25), (0.06, -0.27), (-0.16, -0.26), (-0.34, -0.24)], w, closed=True)
    s.curve([(-0.22, -0.32), (-0.18, -0.52), (-0.08, -0.70), (0.02, -0.82),
             (0.14, -0.88), (0.22, -0.78), (0.16, -0.70), (0.19, -0.32)], w, closed=True)
    s.line([(-0.22, -0.40), (0.19, -0.40)], w * 0.7)


def hat_wide(s, w=0.018):
    s.curve([(-0.56, -0.22), (-0.30, -0.28), (0, -0.29), (0.30, -0.28), (0.56, -0.22)], w)
    s.curve([(-0.28, -0.24), (-0.25, -0.46), (-0.18, -0.62), (0.18, -0.62),
             (0.25, -0.46), (0.28, -0.24)], w)
    s.line([(-0.27, -0.34), (0.27, -0.34)], w * 0.7)


def helm_knight(s, w=0.019):
    # 开面盔：整条外轮廓
    s.curve([(-0.27, 0.10), (-0.29, -0.16), (-0.24, -0.42), (-0.12, -0.58),
             (0.06, -0.62), (0.22, -0.52), (0.28, -0.28), (0.27, 0.10),
             (0.20, 0.16), (-0.20, 0.16)], w, closed=True)
    s.curve([(-0.27, -0.28), (-0.10, -0.33), (0.10, -0.33), (0.27, -0.28)], w * 0.8)
    s.curve([(-0.26, -0.26), (-0.24, 0.10), (-0.18, 0.16)], w * 0.7)
    s.curve([(0.26, -0.26), (0.24, 0.10), (0.18, 0.16)], w * 0.7)


def helm_full(s, w=0.019):
    s.curve([(-0.28, 0.16), (-0.30, -0.12), (-0.24, -0.38), (-0.10, -0.52),
             (0.08, -0.52), (0.22, -0.40), (0.28, -0.16), (0.28, 0.16),
             (0.18, 0.24), (-0.18, 0.24)], w, closed=True)
    s.curve([(-0.28, -0.12), (-0.10, -0.17), (0.10, -0.17), (0.28, -0.12)], w * 0.8)


def crown(s, y=-0.46, h=-0.70, w=0.016):
    s.curve([(-0.34, y), (-0.20, y - 0.03), (0, y - 0.04), (0.20, y - 0.03), (0.34, y),
             (0.30, h), (0.16, y + 0.02), (0.02, h - 0.06), (-0.13, y + 0.02), (-0.30, h)],
            w, closed=True)


def jester_hat(s, w=0.016):
    s.curve([(-0.36, -0.28), (-0.40, -0.44), (-0.52, -0.56), (-0.58, -0.68),
             (-0.46, -0.64), (-0.34, -0.52), (-0.22, -0.64), (-0.06, -0.72),
             (-0.02, -0.88), (0.08, -0.74), (0.16, -0.60), (0.28, -0.70),
             (0.42, -0.76), (0.44, -0.64), (0.34, -0.52), (0.36, -0.28)], w)
    s.curve([(-0.36, -0.27), (-0.14, -0.33), (0.14, -0.33), (0.36, -0.27)], w)
    for x, y in [(-0.58, -0.68), (-0.02, -0.88), (0.42, -0.76)]:
        s.circle(x, y, 0.048, w * 0.8)


def turban(s, w=0.017):
    s.curve([(-0.40, -0.28), (-0.40, -0.50), (-0.20, -0.64), (0.06, -0.64),
             (0.32, -0.52), (0.40, -0.28), (0.20, -0.22), (-0.18, -0.22)], w, closed=True)
    s.curve([(-0.34, -0.44), (-0.10, -0.54), (0.14, -0.52), (0.32, -0.42)], w * 0.8)
    s.curve([(-0.12, -0.58), (0.04, -0.44), (0.20, -0.50)], w * 0.7)
    s.diamond(0, -0.34, 0.055, w * 0.8)


def top_hat(s, w=0.017):
    s.curve([(-0.36, -0.26), (-0.36, -0.52), (-0.32, -0.64), (0.32, -0.64),
             (0.36, -0.52), (0.36, -0.26)], w)
    s.curve([(-0.54, -0.24), (-0.30, -0.27), (0.30, -0.27), (0.54, -0.24)], w)
    s.line([(-0.35, -0.35), (0.35, -0.35)], w * 0.7)


def mask_band(s, w=0.014):
    s.curve([(-0.32, -0.09), (-0.16, -0.16), (0, -0.12), (0.16, -0.16), (0.32, -0.09),
             (0.30, 0.05), (0.15, 0.02), (0, 0.07), (-0.15, 0.02), (-0.30, 0.05)],
            w, closed=True)
    for sx in (-1, 1):
        s.curve([(sx * 0.23, -0.075), (sx * 0.14, -0.095), (sx * 0.125, -0.03),
                 (sx * 0.215, -0.005)], w * 0.8, closed=True)


def headband(s, w=0.015):
    s.curve([(-0.25, -0.34), (-0.10, -0.375), (0.10, -0.375), (0.25, -0.34)], w)
    s.curve([(-0.25, -0.27), (-0.10, -0.305), (0.10, -0.305), (0.25, -0.27)], w)
    s.curve([(0.25, -0.31), (0.33, -0.38), (0.35, -0.28), (0.27, -0.28)], w * 0.9, closed=True)


def wolf_head(s, w=0.019, scale=1.0, dy=0.0):
    k, o = scale, dy

    def P(pts):
        return [(x * k, y * k + o) for x, y in pts]
    s.curve(P([(-0.55, -0.35), (-0.78, -0.90), (-0.26, -0.55), (0, -0.48),
               (0.26, -0.55), (0.78, -0.90), (0.55, -0.35), (0.66, 0.02),
               (0.44, 0.26), (0.28, 0.55), (0, 0.70), (-0.28, 0.55),
               (-0.44, 0.26), (-0.66, 0.02)]), w * k, closed=True)
    s.curve(P([(-0.52, -0.45), (-0.64, -0.72), (-0.34, -0.52)]), w * 0.7 * k, closed=True)
    s.curve(P([(0.52, -0.45), (0.64, -0.72), (0.34, -0.52)]), w * 0.7 * k, closed=True)
    for sx in (-1, 1):
        s.curve(P([(sx * 0.42, -0.02), (sx * 0.28, -0.075), (sx * 0.15, -0.01)]), w * 0.7 * k)
        s.curve(P([(sx * 0.15, -0.01), (sx * 0.28, 0.03), (sx * 0.42, -0.02)]), w * 0.7 * k)
        s.dot(sx * 0.27, -0.02, 0.011 * k)
    s.curve(P([(-0.10, 0.34), (0, 0.50), (0.10, 0.34)]), w * 0.7 * k, closed=True)
    s.line(P([(0, 0.50), (0, 0.58)]), w * 0.7 * k)
    s.curve(P([(0, 0.58), (-0.16, 0.63), (-0.10, 0.55)]), w * 0.65 * k, closed=True)
    s.curve(P([(0, 0.58), (0.16, 0.63), (0.10, 0.55)]), w * 0.65 * k, closed=True)


def fox_head(s, w=0.019):
    s.curve([(-0.34, -0.30), (-0.56, -0.66), (-0.22, -0.50)], w, closed=True)
    s.curve([(0.34, -0.30), (0.56, -0.66), (0.22, -0.50)], w, closed=True)
    s.curve([(-0.30, -0.34), (-0.20, -0.50), (0, -0.54), (0.20, -0.50), (0.30, -0.34),
             (0.26, 0.06), (0.14, 0.28), (0, 0.38), (-0.14, 0.28), (-0.26, 0.06)],
            w, closed=True)
    for sx in (-1, 1):
        s.curve([(sx * 0.22, -0.06), (sx * 0.10, -0.12), (sx * 0.08, 0.0),
                 (sx * 0.20, 0.04)], w * 0.75, closed=True)
        s.dot(sx * 0.15, -0.04, 0.009)
    s.curve([(-0.08, -0.36), (0, -0.30), (0.08, -0.36), (0, -0.42), (-0.08, -0.36)], w * 0.6)
    s.curve([(0, 0.30), (0.08, 0.24), (-0.08, 0.24)], w * 0.7, closed=True)
    s.curve([(0, 0.38), (-0.12, 0.42), (-0.06, 0.36)], w * 0.6)
    s.curve([(0, 0.38), (0.12, 0.42), (0.06, 0.36)], w * 0.6)


def crow_head(s, w=0.018):
    s.curve([(-0.34, 0.20), (-0.38, -0.06), (-0.30, -0.32), (-0.12, -0.46),
             (0.10, -0.46), (0.26, -0.34), (0.32, -0.12), (0.30, 0.10)], w)
    s.curve([(0.28, -0.14), (0.64, -0.02), (0.28, 0.10)], w, closed=True)
    s.circle(0.10, -0.12, 0.052, w * 0.8)
    s.dot(0.10, -0.12, 0.017)
    s.curve([(-0.34, 0.20), (-0.42, 0.34), (-0.26, 0.30), (-0.20, 0.42),
             (-0.06, 0.34), (0.02, 0.46), (0.16, 0.34), (0.26, 0.40)], w * 0.8)


def gargoyle_head(s, w=0.018):
    for sx in (-1, 1):
        s.curve([(sx * 0.26, 0.06), (sx * 0.52, -0.12), (sx * 0.68, -0.40),
                 (sx * 0.58, -0.44), (sx * 0.60, -0.30), (sx * 0.46, -0.34),
                 (sx * 0.48, -0.20), (sx * 0.34, -0.24)], w * 0.85, closed=True)
    s.curve([(-0.30, -0.28), (-0.22, -0.50), (0, -0.56), (0.22, -0.50), (0.30, -0.28),
             (0.28, 0.10), (0.16, 0.36), (0, 0.46), (-0.16, 0.36), (-0.28, 0.10)],
            w, closed=True)
    s.curve([(-0.22, -0.44), (-0.36, -0.60), (-0.48, -0.68)], w * 0.8)
    s.curve([(0.22, -0.44), (0.36, -0.60), (0.48, -0.68)], w * 0.8)
    for sx in (-1, 1):
        s.curve([(sx * 0.22, -0.12), (sx * 0.10, -0.19), (sx * 0.08, -0.03),
                 (sx * 0.20, 0.01)], w * 0.75, closed=True)
    s.line([(-0.12, 0.24), (-0.04, 0.30), (0.04, 0.24), (0.12, 0.30)], w * 0.75)
    s.curve([(-0.16, 0.32), (-0.16, 0.40)], w * 0.6)
    s.curve([(0.16, 0.32), (0.16, 0.40)], w * 0.6)


def bomb_head(s, w=0.019):
    s.circle(0, 0.04, 0.46, w)
    s.curve([(0.16, -0.38), (0.28, -0.52), (0.40, -0.57), (0.50, -0.50)], w)
    for a in range(0, 360, 45):
        r = math.radians(a)
        s.line([(0.50 + math.cos(r) * 0.05, -0.50 + math.sin(r) * 0.05),
                (0.50 + math.cos(r) * 0.10, -0.50 + math.sin(r) * 0.10)], w * 0.55)
    s.circle(-0.15, 0.02, 0.135, w * 0.8)
    s.circle(0.15, 0.02, 0.135, w * 0.8)
    s.line([(-0.02, 0.02), (0.02, 0.02)], w * 0.7)
    s.arc(0, 0.26, 0.13, 0.09, 0, 180, w * 0.7)


def horned_head(s, w=0.019, crown_pts=None):
    s.curve([(-0.30, -0.30), (-0.24, -0.50), (0, -0.56), (0.24, -0.50), (0.30, -0.30),
             (0.26, 0.10), (0.16, 0.36), (0, 0.48), (-0.16, 0.36), (-0.26, 0.10)],
            w, closed=True)
    for sx in (-1, 1):
        s.curve([(sx * 0.24, -0.44), (sx * 0.36, -0.60), (sx * 0.50, -0.76),
                 (sx * 0.58, -0.88), (sx * 0.50, -0.72), (sx * 0.38, -0.56),
                 (sx * 0.28, -0.46)], w * 0.85, closed=True)
    for sx in (-1, 1):
        s.curve([(sx * 0.23, -0.12), (sx * 0.10, -0.20), (sx * 0.08, -0.04),
                 (sx * 0.20, 0.01)], w * 0.8, closed=True)
    s.curve([(-0.14, 0.20), (-0.06, 0.27), (0, 0.21), (0.06, 0.27), (0.14, 0.20)], w * 0.8)
    s.line([(-0.14, 0.32), (-0.08, 0.38)], w * 0.6)
    s.line([(0.14, 0.32), (0.08, 0.38)], w * 0.6)


# ---------------------------------------------------------------- 32 张头像
@head("commoner")
def _(s):
    bust_short(s)
    headband(s)
    face_features(s, mouth="calm")
    robe_collar(s, neck=0.55)


@head("oldRogue")
def _(s):
    bust_short(s)
    face_features(s, brows="angry", mouth="smirk")
    # 烟斗
    s.curve([(0.08, 0.24), (0.26, 0.28), (0.40, 0.29)], 0.012)
    s.curve([(0.40, 0.24), (0.44, 0.34), (0.36, 0.36), (0.36, 0.29)], 0.010, closed=True)
    # 疤
    s.line([(-0.22, -0.15), (-0.15, 0.05)], 0.010)
    s.line([(-0.11, 0.20), (-0.06, 0.22)], 0.008)
    robe_collar(s, neck=0.55)


@head("seer")
def _(s):
    hood(s, peak=-0.74)
    face_features(s, eyes="closed", mouth="calm")
    # 额上第三只眼
    s.curve([(-0.075, -0.25), (0, -0.31), (0.075, -0.25), (0, -0.19)], 0.010, closed=True)
    s.dot(0, -0.25, 0.010)


@head("witch")
def _(s):
    bust_long(s)
    face_features(s, mouth="smile")
    hat_witch(s)
    # 吊坠
    s.curve([(-0.10, 0.56), (0, 0.62), (0.10, 0.56)], 0.008)
    s.circle(0, 0.635, 0.018, 0.008)


@head("guard")
def _(s):
    bust_face(s)
    # 壶形盔：圆顶 + 宽檐
    s.arc(0, -0.22, 0.30, 0.32, 180, 360, 0.017)
    s.line([(-0.30, -0.22), (-0.30, -0.16)], 0.016)
    s.line([(0.30, -0.22), (0.30, -0.16)], 0.016)
    s.curve([(-0.46, -0.18), (-0.24, -0.24), (0, -0.25), (0.24, -0.24), (0.46, -0.18)], 0.017)
    face_features(s, mouth="firm")
    armor_collar(s, neck=0.53, neck_top=0.35)


@head("hunter")
def _(s):
    bust_face(s)
    hat_wide(s)
    face_features(s, mouth="firm")
    # 帽羽
    s.curve([(0.16, -0.56), (0.28, -0.72), (0.44, -0.80), (0.50, -0.74),
             (0.36, -0.66), (0.26, -0.58)], 0.011, closed=True)
    robe_collar(s, neck=0.55)


@head("idiot")
def _(s):
    bust_face(s)
    jester_hat(s)
    face_features(s, brows="sad", mouth="smile")


@head("knight")
def _(s):
    helm_full(s)
    armor_collar(s, neck=0.47)
    # 十字面缝
    s.line([(-0.24, -0.12), (0.24, -0.12)], 0.014)
    s.line([(0, -0.12), (0, 0.22)], 0.014)
    # 盔缨
    s.curve([(-0.04, -0.52), (-0.14, -0.66), (-0.30, -0.74), (-0.38, -0.70),
             (-0.24, -0.62), (-0.08, -0.54)], 0.012, closed=True)


@head("dreamweaver")
def _(s):
    bust_long(s)
    face_features(s, eyes="closed", mouth="calm")
    # 梦网环
    s.circle(0, -0.06, 0.60, 0.012)
    s.circle(0, -0.06, 0.52, 0.008)
    # 两侧垂羽
    for sx in (-1, 1):
        s.curve([(sx * 0.50, 0.34), (sx * 0.60, 0.50), (sx * 0.52, 0.70),
                 (sx * 0.46, 0.60), (sx * 0.50, 0.44)], 0.010, closed=True)
        s.line([(sx * 0.52, 0.40), (sx * 0.52, 0.66)], 0.007)


@head("demonHunter")
def _(s):
    bust_face(s)
    hat_wide(s)
    face_features(s, brows="angry", mouth="firm")
    s.line([(-0.19, 0.02), (-0.11, 0.05)], 0.008)
    # 高领
    for sx in (-1, 1):
        s.curve([(sx * 0.18, 0.55), (sx * 0.28, 0.72), (sx * 0.26, 0.92)], 0.012)


@head("werewolf")
def _(s):
    wolf_head(s, 0.019, 0.90, 0.02)
    # 毛领
    s.curve([(-0.56, 0.78), (-0.40, 0.62), (-0.20, 0.56), (0, 0.54),
             (0.20, 0.56), (0.40, 0.62), (0.56, 0.78)], 0.012)


@head("wolfKing")
def _(s):
    wolf_head(s, scale=0.84, dy=0.10)
    crown(s, -0.44, -0.68)


@head("whiteWolfKing")
def _(s):
    wolf_head(s, scale=0.82, dy=0.12)
    # 尖冠
    s.curve([(-0.34, -0.34), (0.34, -0.34), (0.30, -0.62), (0.16, -0.46),
             (0.02, -0.72), (-0.12, -0.46), (-0.26, -0.64)], 0.011, closed=True)


@head("wolfBeauty")
def _(s):
    bust_long(s)
    face_features(s, mouth="smile")
    # 狼耳
    s.curve([(-0.30, -0.34), (-0.46, -0.60), (-0.18, -0.48)], 0.012, closed=True)
    s.curve([(0.30, -0.34), (0.46, -0.60), (0.18, -0.48)], 0.012, closed=True)
    # 玫瑰
    s.circle(0.42, 0.40, 0.10, 0.010)
    s.circle(0.42, 0.40, 0.055, 0.008)
    s.circle(0.42, 0.40, 0.018, 0.007)
    s.curve([(0.42, 0.50), (0.40, 0.60), (0.34, 0.64)], 0.008)
    s.curve([(0.33, 0.62), (0.27, 0.58), (0.32, 0.54)], 0.007, closed=True)


@head("nightmare")
def _(s):
    horned_head(s)
    s.curve([(-0.10, 0.44), (-0.18, 0.60), (-0.10, 0.74)], 0.009)
    s.curve([(0.04, 0.46), (0.08, 0.64), (0.0, 0.78)], 0.009)
    s.curve([(0.16, 0.42), (0.24, 0.58), (0.20, 0.72)], 0.009)


@head("undeadKnight")
def _(s):
    helm_full(s)
    armor_collar(s, neck=0.47)
    # 骷髅眼
    for x in (-0.10, 0.10):
        s.circle(x, -0.04, 0.045, 0.009)
    s.curve([(0, -0.02), (-0.03, 0.08), (0.03, 0.08)], 0.008, closed=True)
    s.line([(-0.12, 0.18), (0.12, 0.18)], 0.008)
    # 火
    for x, h in [(-0.16, -0.34), (0.0, -0.40), (0.16, -0.32)]:
        s.curve([(x - 0.04, -0.52), (x - 0.09, -0.66), (x, -0.52 + h + 0.26),
                 (x + 0.06, -0.62), (x + 0.04, -0.52)], 0.009, closed=True)


@head("miracleMerchant")
def _(s):
    bust_face(s)
    turban(s)
    face_features(s, mouth="smile")
    # 八字胡
    s.curve([(-0.01, 0.13), (-0.10, 0.18), (-0.17, 0.12)], 0.009)
    s.curve([(0.01, 0.13), (0.10, 0.18), (0.17, 0.12)], 0.009)
    s.curve([(0, 0.22), (0, 0.30)], 0.007)
    # 耳环
    s.circle(0.31, 0.12, 0.035, 0.009)
    s.curve([(-0.18, 0.55), (-0.08, 0.66), (0, 0.68), (0.08, 0.66), (0.18, 0.55)], 0.012)


@head("thief")
def _(s):
    bust_short(s)
    hood(s, peak=-0.68, drape=0.90)
    mask_band(s)
    s.curve([(-0.06, 0.22), (0.04, 0.20), (0.10, 0.25)], 0.009)


@head("prince")
def _(s):
    bust_short(s)
    crown(s, -0.50, -0.76)
    face_features(s, mouth="calm")
    s.curve([(-0.18, 0.55), (-0.09, 0.65), (0, 0.68), (0.09, 0.65), (0.18, 0.55)], 0.012)
    s.circle(0, 0.64, 0.022, 0.008)


@head("timeWolf")
def _(s):
    # 时钟环
    s.circle(0, -0.02, 0.78, 0.012)
    for i in range(12):
        a = math.radians(i * 30)
        r0 = 0.68 if i % 3 else 0.64
        s.line([(math.cos(a) * r0, -0.02 + math.sin(a) * r0),
                (math.cos(a) * 0.74, -0.02 + math.sin(a) * 0.74)], 0.008)
    s.line([(0, -0.02), (0, -0.42)], 0.010)
    s.line([(0, -0.02), (0.24, -0.10)], 0.009)
    wolf_head(s, 0.019, 0.86, 0.08)


@head("whiteLady")
def _(s):
    veil(s)
    bust_long(s)
    face_features(s, eyes="closed", mouth="calm")
    s.curve([(-0.05, -0.42), (0, -0.37), (0.05, -0.42), (0, -0.47), (-0.05, -0.42)], 0.007)


@head("wolfWitch")
def _(s):
    wolf_head(s, 0.019, 0.93, 0.06)
    s.curve([(-0.09, -0.20), (0, -0.27), (0.09, -0.20), (0, -0.13)], 0.010, closed=True)
    s.dot(0, -0.20, 0.010)
    s.arc(0, -0.34, 0.10, 0.10, 60, 300, 0.009)


@head("bomber")
def _(s):
    bomb_head(s)
    # 面部护目镜里的眼睛
    for x in (-0.15, 0.15):
        s.dot(x, 0.02, 0.012)


@head("wildChild")
def _(s):
    bust_short(s)
    face_features(s, mouth="smile")
    # 乱发
    s.curve([(-0.25, -0.36), (-0.32, -0.52), (-0.22, -0.48), (-0.30, -0.64),
             (-0.16, -0.56), (-0.08, -0.70), (0.0, -0.58), (0.10, -0.68),
             (0.14, -0.54), (0.26, -0.60), (0.20, -0.46), (0.28, -0.38)], 0.010)
    # 叶子
    s.curve([(0.16, -0.44), (0.30, -0.56), (0.40, -0.46), (0.26, -0.37)], 0.009, closed=True)
    s.line([(0.27, -0.45), (0.34, -0.41)], 0.006)


@head("secretAdmirer")
def _(s):
    bust_long(s)
    face_features(s, mouth="smile")
    # 心
    s.curve([(0.40, -0.62), (0.34, -0.68), (0.30, -0.61), (0.40, -0.50),
             (0.50, -0.61), (0.46, -0.68), (0.40, -0.62)], 0.008, closed=True)
    # 腮红
    for sx in (-1, 1):
        s.curve([(sx * 0.14, 0.12), (sx * 0.21, 0.10)], 0.006)
        s.curve([(sx * 0.13, 0.16), (sx * 0.20, 0.14)], 0.006)


@head("gravedigger")
def _(s):
    hood(s, peak=-0.62, drape=0.86)
    face_features(s, eyes="closed", mouth="firm")
    # 铲
    s.line([(0.60, 0.88), (0.60, 0.06)], 0.010)
    s.line([(0.53, 0.06), (0.67, 0.06)], 0.010)
    s.curve([(0.51, 0.88), (0.60, 0.96), (0.69, 0.88), (0.67, 0.74), (0.53, 0.74)],
            0.009, closed=True)
    s.line([(0.60, 0.78), (0.60, 0.90)], 0.007)


@head("gargoyle")
def _(s):
    gargoyle_head(s)
    # 耳后翅膀
    for sx in (-1, 1):
        s.curve([(sx * 0.36, -0.10), (sx * 0.56, -0.30), (sx * 0.62, -0.52),
                 (sx * 0.52, -0.44), (sx * 0.50, -0.30), (sx * 0.42, -0.32)],
                0.009, closed=True)


@head("cupid")
def _(s):
    bust_short(s)
    face_features(s, mouth="smile")
    # 卷发
    for x, y in [(-0.16, -0.52), (0, -0.58), (0.16, -0.52)]:
        s.circle(x, y, 0.09, 0.009)
    # 小翅膀
    for sx in (-1, 1):
        s.curve([(sx * 0.40, 0.10), (sx * 0.58, -0.02), (sx * 0.62, 0.16),
                 (sx * 0.54, 0.26), (sx * 0.46, 0.18)], 0.009, closed=True)


@head("foxSpirit")
def _(s):
    fox_head(s)
    s.curve([(0, 0.50), (0, 0.58), (-0.10, 0.62)], 0.008)
    s.curve([(0, 0.58), (0.10, 0.62)], 0.008)


@head("bloodMoon")
def _(s):
    bust_long(s)
    face_features(s, eyes="closed", mouth="calm")
    # 月牙
    s.arc(-0.08, -0.12, 0.62, 0.62, 60, 300, 0.011)
    s.arc(0.0, -0.12, 0.54, 0.54, 60, 300, 0.009)
    # 血泪
    s.curve([(-0.16, -0.02), (-0.19, 0.10), (-0.16, 0.16), (-0.13, 0.10)], 0.008, closed=True)
    # 额前月牙
    s.arc(0, -0.33, 0.07, 0.07, 60, 300, 0.008)


@head("magician")
def _(s):
    bust_face(s)
    top_hat(s)
    face_features(s, mouth="smile")
    s.curve([(-0.01, 0.13), (-0.10, 0.18), (-0.17, 0.12)], 0.009)
    s.curve([(0.01, 0.13), (0.10, 0.18), (0.17, 0.12)], 0.009)
    s.curve([(0, 0.22), (0, 0.30)], 0.007)


@head("crow")
def _(s):
    crow_head(s)



# ---------------------------------------------------------------- 卡面
def draw_name(p, img, card):
    name = card["name"]
    size = 94 if len(name) <= 2 else (86 if len(name) == 3 else 78)
    tracking = 22 if len(name) == 2 else (14 if len(name) == 3 else 9)
    mask = text_mask(name, size, "SemiBold", tracking, 375, 148)
    glow(img, mask, GOLD, 12, 0.16)
    overlay(img, mask, gradient_rgba((W2, H2), [
        (0.09, (250, 242, 224)), (0.17, (238, 214, 168)), (0.24, (196, 158, 96)),
    ]))

    # 名字下的装饰
    p.line([(326, 214), (356, 214)], fill=(*GOLD, 80), width=0.9)
    p.line([(394, 214), (424, 214)], fill=(*GOLD, 80), width=0.9)
    p.line([(368, 214), (375, 207), (382, 214), (375, 221), (368, 214)],
           fill=(*GOLD, 150), width=0.9)


def disc_mask():
    m = Image.new("L", (W2, H2), 0)
    ImageDraw.Draw(m).ellipse([(CX - R) * K, (CY - R) * K, (CX + R) * K, (CY + R) * K], fill=255)
    return m


def draw_head(img, theme, card):
    fn = HEAD.get(card["id"])
    if not fn:
        return
    layer = Image.new("L", (W2, H2), 0)
    fn(Sigil(layer, 375, 582, 212))
    layer = ImageChops.multiply(layer, disc_mask())
    glow(img, layer, (255, 250, 240), 5, 0.10)
    overlay(img, layer, (255, 252, 244), 0.84)


def draw_bottom(p, theme):
    p.line([(300, 948), (345, 948)], fill=(*GOLD, 55), width=0.8)
    p.line([(405, 948), (450, 948)], fill=(*GOLD, 55), width=0.8)
    p.text(375, 948, f"{theme['name']} 牌", 11, fill=(*theme["line"], 120), anchor="mm", tracking=4)


def render(card, idx, total):
    theme = THEMES[card["cat"]]
    img = make_bg(theme, idx)
    p = Pen(img)
    p.rect((22, 22, 728, 1028), radius=20, outline=(*GOLD, 45), width=1.2)
    draw_name(p, img, card)
    draw_disc(p, img, theme, idx)
    draw_head(img, theme, card)
    draw_bottom(p, theme)
    return img.resize((W, H), Image.LANCZOS)


# ---------------------------------------------------------------- 输出
def latinize(cid):
    return re.sub(r"(?<!^)(?=[A-Z])", " ", cid).upper()


def load_cards():
    wb = openpyxl.load_workbook(ROOT / "卡牌.xlsx", data_only=True)
    ws = wb.active
    rows = [r for r in ws.iter_rows(values_only=True) if r and r[0]]
    cards = []
    for name, cat, text, copies in rows[1:]:
        name = str(name).strip()
        if name not in IDS:
            continue
        cid = IDS[name]
        cards.append(dict(id=cid, name=name,
                          cat={"术": "shu", "义": "yi", "贪": "tan"}[str(cat).strip()],
                          text=str(text).strip(), copies=int(copies), latin=latinize(cid)))
    return cards


def contact_sheet(cards, out):
    tw, th = 210, 294
    cols, gap, label = 8, 16, 34
    rows = math.ceil(len(cards) / cols)
    sheet = Image.new("RGB", (cols * tw + (cols + 1) * gap,
                             rows * (th + label) + (rows + 1) * gap), (12, 10, 8))
    d = ImageDraw.Draw(sheet)
    f = ImageFont.truetype(SANS, 15)
    for i, c in enumerate(cards):
        col, row = i % cols, i // cols
        x = gap + col * (tw + gap)
        y = gap + row * (th + label + gap)
        im = Image.open(OUT / f"{i + 1:02d}-{c['id']}.png").resize((tw, th), Image.LANCZOS)
        sheet.paste(im, (x, y))
        d.text((x + tw / 2, y + th + 10), c["name"], font=f, fill=(214, 196, 168), anchor="ma")
    sheet.save(out, optimize=True)


def build_gallery(cards, out):
    import html
    items = []
    for i, c in enumerate(cards, 1):
        theme = THEMES[c["cat"]]
        items.append(
            f'<article class="card" data-cat="{c["cat"]}" style="--c:rgb{theme["line"]}">'
            f'<a href="{i:02d}-{c["id"]}.png"><img loading="lazy" src="{i:02d}-{c["id"]}.png" alt="{html.escape(c["name"])}"></a>'
            f'<div class="meta"><span class="tag">{theme["name"]}</span>'
            f'<span class="name">{html.escape(c["name"])}</span><span class="copies">×{c["copies"]}</span></div></article>'
        )
    out.write_text(GALLERY_HTML.replace("<!--ITEMS-->", "\n".join(items)), encoding="utf-8")


GALLERY_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>十字棋 · 卡牌图鉴</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b0908; color: #e9dcc8;
         font-family: "Noto Serif SC", "Songti SC", "SimSun", serif; }
  header { padding: 46px 24px 8px; text-align: center; }
  header h1 { margin: 0 0 8px; font-size: 32px; letter-spacing: 12px; font-weight: 700;
              background: linear-gradient(180deg,#f8ecd0,#c99a52); -webkit-background-clip: text;
              background-clip: text; color: transparent; }
  header p { margin: 0; color: #8d7b64; font-size: 13px; letter-spacing: 3px; }
  .filters { display: flex; justify-content: center; gap: 8px; padding: 20px 0 6px; flex-wrap: wrap; }
  .filters button { font: inherit; font-size: 13px; letter-spacing: 2px; color: #b9a486;
                    background: #171310; border: 1px solid #33291d; border-radius: 999px;
                    padding: 6px 18px; cursor: pointer; }
  .filters button:hover { color: #e6c483; border-color: #6b5228; }
  .filters button.on { color: #1a140d; background: linear-gradient(180deg,#e8bf6d,#c8934f); border-color: #a97a34; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
          gap: 26px; max-width: 1500px; margin: 0 auto; padding: 26px 28px 80px; }
  .card img { display: block; width: 100%; height: auto; border-radius: 10px;
              box-shadow: 0 18px 40px rgba(0,0,0,.55), 0 0 0 1px rgba(214,172,96,.14);
              transition: transform .22s ease, box-shadow .22s ease; }
  .card a:hover img { transform: translateY(-5px); box-shadow: 0 26px 54px rgba(0,0,0,.7), 0 0 0 1px var(--c); }
  .meta { display: flex; align-items: baseline; gap: 8px; padding: 10px 2px 0; }
  .tag { font-size: 11px; color: var(--c); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent);
         border-radius: 4px; padding: 1px 6px; letter-spacing: 1px; }
  .name { font-size: 15px; letter-spacing: 2px; color: #e6d5ba; }
  .copies { margin-left: auto; font-size: 12px; color: #8d7b64; }
  .hidden { display: none; }
  footer { text-align: center; color: #5f5140; font-size: 12px; letter-spacing: 2px; padding-bottom: 40px; }
</style>
</head>
<body>
<header>
  <h1>十字棋</h1>
  <p>卡 牌 图 鉴 · 32 种 · 70 张</p>
</header>
<div class="filters">
  <button class="on" data-f="all">全部</button>
  <button data-f="shu">术</button>
  <button data-f="yi">义</button>
  <button data-f="tan">贪</button>
</div>
<main class="grid">
<!--ITEMS-->
</main>
<footer>点击卡面查看原图</footer>
<script>
  for (const b of document.querySelectorAll('.filters button')) {
    b.onclick = () => {
      document.querySelectorAll('.filters button').forEach(x => x.classList.toggle('on', x === b));
      const f = b.dataset.f;
      document.querySelectorAll('.card').forEach(c => c.classList.toggle('hidden', f !== 'all' && c.dataset.cat !== f));
    };
  }
</script>
</body>
</html>
"""


def main(argv):
    cards = load_cards()
    OUT.mkdir(parents=True, exist_ok=True)
    only = set(argv)
    for i, c in enumerate(cards, 1):
        if only and c["name"] not in only and c["id"] not in only:
            continue
        render(c, i, len(cards)).save(OUT / f"{i:02d}-{c['id']}.png", optimize=True, dpi=(300, 300))
        print(f"[{i:02d}/{len(cards)}] {c['name']} -> {i:02d}-{c['id']}.png")
    if not only:
        (OUT / "manifest.json").write_text(
            json.dumps([{**c, "index": i, "file": f"{i:02d}-{c['id']}.png"}
                        for i, c in enumerate(cards, 1)], ensure_ascii=False, indent=2),
            encoding="utf-8")
        build_gallery(cards, OUT / "index.html")
        contact_sheet(cards, OUT / "preview.png")


if __name__ == "__main__":
    import sys
    main(sys.argv[1:])
