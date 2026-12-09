# 狼人杀十子棋

> 15×15 棋盘上的双人卡牌棋：同色棋子连成 **10 子**触发判定，出牌、骗牌、反制、反转，撑过判定的那个人赢。

[在线试玩](https://madoka-m111.github.io/crosschess/) · [完整规则](RULES.md) · [部署文档](deploy/DEPLOY.md)

<p align="center">
  <img src="docs/screenshot-desktop.png" alt="电脑端对局界面" width="820">
  <br>
  <img src="docs/screenshot-mobile.png" alt="手机端对局界面" width="250">
</p>

## 这是什么

- **棋盘**：15×15，五连摸牌，十子连线触发判定；判定窗口里用术牌拆线、换子、反制
- **卡牌**：32 种 / 70 张，分 **术**（响应）、**义**（攻防）、**贪**（高风险收益）三类
- **对局**：两人开局，创建房间拿 4 位房间码，把链接发给对方即可联机；断线可用令牌重连
- **平台**：电脑端三栏布局，手机端一屏固定布局，两边都能玩
- **开箱即用**：零外部服务依赖，一个 Node 进程同时托管页面和 WebSocket

## 玩法速览

1. **出牌阶段**：每个回合必须打出一张牌或摸一张牌，才能进入落子
2. **落子阶段**：默认落 1 子，第 11 / 21 / 31 / 41 回合起加速；五子连线额外摸牌
3. **判定窗口**：有人连成 10 子时，双方用术牌响应——白痴无效、摄梦人夺牌、猎人拆子、炸弹人清区、纯白之女换子、守卫保子，结算完再判胜负
4. **胜利**：结算时仍保有 10 子连线的玩家获胜；棋盘落满平局

卡牌效果、响应顺序、判定细节见 [RULES.md](RULES.md)，游戏内「规则 / 图鉴」按钮也能直接查。

## 快速开始

```bash
git clone https://github.com/madoka-m111/crosschess.git
cd crosschess
pnpm install
pnpm start          # 打包并启动服务器
```

打开 <http://127.0.0.1:8787> → 「创建房间」→ 把生成的链接发给朋友。

- **同一个 WiFi**：用界面上的「局域网链接」（形如 `http://192.168.1.103:8787/?room=XXXX`）
- **不在同一网络**：把端口暴露到公网，见下方「部署」

> 服务端直接运行 TypeScript，需要 **Node ≥ 22.6**。

## 开发

```bash
pnpm dev        # 前端开发服务器 5173，/ws 代理到 8787
pnpm serve      # 另开一个窗口启动房间服务器
pnpm test       # 棋盘几何 + 回合引擎测试
```

房间协议测试需要先起服务器：`pnpm serve` 后运行 `node tests/room.test.ts`。

## 部署

### 方式一：Docker + Caddy（推荐，自动 HTTPS）

```bash
cp .env.example .env      # 填 DOMAIN=chess.example.com
docker compose up -d --build
```

### 方式二：裸 Node + Nginx/Caddy

`deploy/` 下有 Caddyfile、nginx.conf、systemd 服务文件；完整步骤和常见坑见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。

### 方式三：Render / 类似平台

仓库自带 `render.yaml`，新建 Web Service 指向本仓库即可。

> 关键：**页面和 `/ws` 必须同一个源**。只代理静态文件会出现「页面能开、房间一直等对手」。

### 纯静态托管（P2P，无后端）

`pnpm build:toy` 产出 `dist-toy/`，走 PeerJS 直连，可以扔到 GitHub Pages 或 B站 Toy：

- 房主必须一直开着页面，关掉房间就没了
- 双方都要能连上 PeerJS 公共信令，跨运营商偶尔打洞失败
- 没有服务端，防作弊能力为零，只适合朋友之间玩

## 项目结构

| 路径 | 作用 |
|---|---|
| `src/board.ts` | 棋盘、连续线段、五连计分、十连判定 |
| `src/cards.ts` | 32 种卡牌、70 张牌堆数据 |
| `src/game.ts` | 回合状态机：发牌、出牌、响应、判定、胜负 |
| `src/protocol.ts` | 服务端与客户端共用的对局快照 |
| `src/net.ts` | 房间连接层（WebSocket / PeerJS） |
| `src/main.ts` | 大厅、对局界面、Canvas 棋盘、移动端布局 |
| `server/index.ts` | 房间服务器：建/加入房间、座位令牌、断线重连 |
| `tests/` | 棋盘、引擎、房间协议测试 |

## 已知简化

规则里没写死的地方，先按能玩的方式实现：

- 纯白之女转化对方**本回合落下的全部棋子**，且只对未达成连线的一方开放；转化后若形成新十连，会开启新一轮判定
- 恶灵骑士只反弹「以对方为目标的非术牌」，反弹效果由原施放者承受
- 守卫只保住自己的棋子，对方棋子照常被消除

## 许可

[MIT](LICENSE) © 2026 madoka-m111

「狼人杀」为他人商标，本项目是非商业的爱好者作品，与商标持有方无关。
