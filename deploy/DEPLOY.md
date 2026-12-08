# 部署到服务器

目标：`https://你的域名` 打开就能开房间，页面和 WebSocket 都在同一个源上。

## 先决条件

- 一台能跑 Docker 或 Node **≥ 22.6** 的服务器（1 核 1G 够用，房间状态在内存里）
- 一个域名，A 记录指向服务器 IP（用 Caddy 自动签证书时需要）
- 防火墙放行 80 / 443

---

## 方式 A：Docker + Caddy（推荐，证书全自动）

```bash
# 把项目传到服务器，例如 /opt/cross-chess
cd /opt/cross-chess
cp .env.example .env
vim .env            # 改成 DOMAIN=chess.example.com

docker compose up -d --build
docker compose logs -f caddy   # 看到证书签发成功后 Ctrl-C
```

访问 `https://chess.example.com` 即可。

国内服务器拉 npm 慢的话，在 `.env` 里再加一行：

```ini
NPM_REGISTRY=https://registry.npmmirror.com
```

Caddy 的 `reverse_proxy` 会自动处理 WebSocket 升级，不需要额外配置。

---

## 方式 B：服务器直接跑 Node + systemd

适合不想装 Docker 的机器。

```bash
# 1. 装 Node 22.6+（需要原生支持 .ts 的类型擦除）
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs
npm install -g pnpm@11

# 2. 装依赖并构建
cd /opt/cross-chess
pnpm install
pnpm build

# 3. 装成服务
cp deploy/cross-chess.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now cross-chess
curl http://127.0.0.1:8080/healthz
```

前面再挂 Caddy（自动 TLS）：

```
chess.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8080
}
```

或者挂 Nginx + certbot，配置见 `deploy/nginx.conf`。

---

## 方式 C：Nginx 反向代理

```bash
cp deploy/nginx.conf /etc/nginx/conf.d/cross-chess.conf
# 把 server_name 和证书路径改成你的
nginx -t && systemctl reload nginx
certbot --nginx -d chess.example.com
```

Nginx 这份配置的关键是 `/ws` 那段：

```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
proxy_read_timeout 3600s;
```

少了这几行，页面能打开，但房间会一直卡在「等待对手加入」。

---

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8080` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址，容器内保持默认 |
| `NPM_REGISTRY` | 官方源 | 仅构建期使用，国内可换 npmmirror |

---

## 上线验收清单

1. `curl https://你的域名/healthz` 返回 `{"ok":true,"rooms":0,...}`
2. 打开首页 → 创建房间 → 出现 4 位房间码
3. 用手机 4G（不要连 WiFi）打开房间链接 → 能进房、能看到对手在线
4. 两边各落一子 → 对方棋盘实时更新
5. 浏览器 F12 → Network → WS 帧状态是 **101 Switching Protocols**

第 3 步是真正的验收：手机流量能进，才说明公网链路是通的，而不是只在局域网内自嗨。

---

## 常见坑

**页面能开，但一直「等待对手加入」**
99% 是 `/ws` 没升级成功。检查反向代理是否带了 `Upgrade` / `Connection` 头，以及是否把 `/ws` 也代理到了 8080。只代理静态文件目录是不够的。

**证书申请失败**
域名没解析到这台机器，或 80 端口被别的东西占着（Caddy 走 HTTP-01 验证需要 80）。

**房间玩着玩着没了**
房间状态在进程内存里，重启服务、重新部署都会清空。升级尽量挑没人玩的时候。

**能不能开两台机器做负载均衡**
不能，现在房间状态在单进程内存里。要做的话先把房间状态抽到 Redis，再谈水平扩容。

**别让 CDN 缓存 index.html**
`index.html` 已经带了 `no-store`，但如果你在前面又套了一层 CDN，记得排除它。带 hash 的 `/assets/*` 可以放心长缓存。

---

## 更新已部署的实例

```bash
cd /opt/cross-chess
git pull            # 或重新上传
docker compose up -d --build    # Docker 方式
# systemd 方式：
# pnpm install && pnpm build && systemctl restart cross-chess
```
