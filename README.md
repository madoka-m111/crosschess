# 狼人杀十子棋

15×15 棋盘、同线连续十子即触发判定的对战棋。规则见 [RULES.md](RULES.md)，卡牌数据来自《工作簿1.xlsx》。

支持开房间联机：一方创建房间，把链接发给对方，两人同时在线即可对下。

## 联机跑起来

```powershell
pnpm install
pnpm build        # 打包前端到 dist/
pnpm serve        # 启动房间服务器，默认 8787
```

打开 <http://127.0.0.1:8787> → 「创建房间」→ 复制链接发给朋友。

- **同一个 WiFi**：用界面上那行「局域网链接」（形如 `http://192.168.1.103:8787/?room=XXXX`），对方能直接打开。
- **不在一个网络**：需要把这个端口暴露到公网，见下面「公网访问」。

开发模式：`pnpm dev` + 另开一个窗口 `pnpm serve`（Vite 会把 `/ws` 代理到 8787）。

> 服务端直接运行 TypeScript，需要 **Node ≥ 22.6**（本机 Node 26 与 DSH 内置 Node 24 都满足）。

## 公网访问（放到服务器）

完整步骤见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。最省事的是 Docker + Caddy：

```bash
cp .env.example .env      # 填 DOMAIN=chess.example.com
docker compose up -d --build
```

Caddy 自动签证书、自动处理 WebSocket，访问 `https://你的域名` 即可。

不想用 Docker 的机器，用 systemd + Caddy/Nginx 的裸 Node 方案，配置都在 `deploy/` 里：

| 文件 | 用途 |
|---|---|
| `Dockerfile` / `docker-compose.yml` | 多阶段构建 + Caddy 自动 TLS |
| `deploy/Caddyfile` | Caddy 反代（WS 自动支持） |
| `deploy/nginx.conf` | Nginx 反代（含 `/ws` 升级配置） |
| `deploy/cross-chess.service` | systemd 守护 |
| `deploy/DEPLOY.md` | 三种部署方式 + 常见坑 |

页面和 `/ws` 必须走同一个源；只代理静态文件会表现为「页面能开、房间一直等对手」。

## 发布到 B站 Toy

Toy 只托管静态文件（[官方 FAQ](https://m.bilibili.com/opus/1241171666570051585) 明确说后端脚本会被过滤），跑不了 Node，所以联机改成 **WebRTC 直连**：信号走 PeerJS 公共服务器，数据走点对点，零后端。

```powershell
pnpm build:toy      # 产出 dist-toy/
```

把 `dist-toy/` 整个上传即可，入口是 `index.html`。

Toy 的硬约束和对应处理：

| 约束 | 处理 |
|---|---|
| 页面挂在 `/toy/<slug>/` 子路径，绝对路径会白屏 | `vite.config.ts` 已设 `base: './'` |
| 入口 `index.html` 解压后不能超 1MB | 当前 398 字节 |
| 整包不超过 50MB | 当前约 120KB |
| 只接受白名单后缀（html/js/css/json/png/svg/mp3…） | 产物只有 html/js/css |
| 需要 Toy 权限 + 内容审核 | 在创作中心申请内测资格后发布 |

直连模式的限制，发布前得知道：

- 房主必须一直开着页面，关掉房间就没了
- 双方都要能连上 `0.peerjs.com` 信令，且 NAT 允许打洞；同一 WiFi 最稳，跨运营商偶尔会失败
- 没有服务端，防作弊能力没有——只适合朋友之间玩

如果哪天想要稳定的联机，还是回到服务器版（`pnpm build`），Toy 那边只当展示页也行。

本地预览 Toy 产物：

```powershell
node scripts/serve-static.ts dist-toy     # http://127.0.0.1:4180
```

## 部署到 GitHub Pages（免费，P2P）

仓库里带了 `.github/workflows/deploy-pages.yml`：推到 `main` 就自动构建 `dist-toy` 并发到 Pages，不需要买服务器。

1. 在 GitHub 新建一个**公开**仓库（免费版 Pages 只对公开仓库开放）
2. 推代码（见下方命令）
3. 仓库 Settings → Pages → Source 选 **GitHub Actions**
4. 等 Actions 跑完，地址是 `https://<用户名>.github.io/<仓库名>/`

注意：

- 这是 P2P 版，房主要一直开着页面，房间才存在
- 双方都要能连上 PeerJS 公共信令；`github.io` 在国内访问不稳定，打不开的话挂梯子或换 Cloudflare Pages
- 页面跑在 `/<仓库名>/` 子路径下，`base: './'` 已经处理好了

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 前端开发服务器（5173），`/ws` 代理到 8787 |
| `pnpm build` | 类型检查 + 打包到 `dist/` |
| `pnpm serve` | 房间服务器：静态托管 + WebSocket |
| `pnpm test` | 棋盘与回合引擎的单元测试 |

## 目录

| 文件 | 作用 |
|---|---|
| `src/board.ts` | 棋盘、极大线段、五连计分、十连判定 |
| `src/cards.ts` | 32 种牌、70 张牌堆的数据表 |
| `src/game.ts` | 回合状态机：发牌、落子、摸牌、加速、胜负 |
| `src/net.ts` | 房间传输层：WebSocket（自建服务器）/ PeerJS 直连（零后端） |
| `src/protocol.ts` | 服务端与浏览器房主共用的对局快照格式 |
| `src/main.ts` | 大厅、房间界面、Canvas 棋盘 |
| `server/index.ts` | 房间服务器：建房间、加入、落子转发、断线处理 |
| `scripts/seed-room.ts` | 造一个进行中的房间，便于截图调试 |
| `scripts/serve-static.ts` | 本地静态服务器，预览 dist-toy |
| `tests/` | 棋盘几何、回合流程、房间协议测试 |

## 当前进度

已跑通：
- 两种联机传输：自建 WebSocket 服务器（服务端权威）/ PeerJS 直连（纯静态可用）
- 开房间 / 房间码加入 / 链接分享 / 局域网地址提示
- **出牌阶段**：回合开始必须二选一（出牌或摸牌），不能跳过直接落子；血月使徒期间按规则可直接落子
- **卡面手牌**：`public/cards/` 下 32 张 WebP 卡面（由 `art/build_card_webp.py` 从原画压缩生成），第一次点卡牌看效果，第二次点才打出
- **全部 32 张牌**：主动牌、被动术牌、自动触发牌
- **术牌响应窗口**：白痴 / 摄梦人 / 恶灵骑士 / 守卫，后手优先、逆序结算、可连锁
- **十字连线判定窗口**：猎人 / 炸弹人 / 纯白之女 / 守卫生效后再判胜负，咒狐反转
- 服务端权威判定，手牌只在本地可见（对手只拿到张数）
- 随机先行、先手 4 张 / 后手 6 张
- 回合推进、基础落子 1 + 第 11/21/31/41 轮加速
- 五连奖励：一条线只计一次，多方向分别计数，十连线不计
- 手牌上限 7、牌堆抽干洗弃牌堆
- 十子连线判胜、棋盘落满平局、房主重开

已知简化（规则没写死，先按能玩的方式实现）：

- 纯白之女会把达成连线一方本回合落下的所有棋子转成自己的（只对未达成连线的那一方开放）
- 恶灵骑士把效果反弹给原施放者
- 守卫只保住自己的棋子，对方的棋子照常被消除

待接入：
- 断线重连（现在刷新会以新座位重进）、AI 对手
