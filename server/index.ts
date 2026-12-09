/**
 * 狼人杀十子棋房间服务器：静态托管 dist + WebSocket 房间中继。
 * 服务端权威判定，手牌只发给本人。
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { Game } from '../src/game.ts';
import { buildSnapshot } from '../src/protocol.ts';
import type { Player } from '../src/board.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '..', 'dist');
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

interface Seat {
  ws: WebSocket | null;
  /** 座位令牌：掉线后用同一个令牌可以回到原来的座位。 */
  token: string;
}

interface Room {
  code: string;
  game: Game;
  seats: [Seat, Seat];
  /** 房主所在的座位；房主掉线后自动转给留下的人。 */
  hostSide: Player;
  lastActive: number;
}

const rooms = new Map<string, Room>();
const startedAt = Date.now();

function newToken(): string {
  return Array.from({ length: 20 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
}

/** 每个连接允许的失败加入次数，防止用脚本穷举房间码。 */
const joinAttempts = new Map<WebSocket, { count: number; resetAt: number }>();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

// ---------- 静态文件 ----------

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, uptime: Math.round((Date.now() - startedAt) / 1000) }));
    return;
  }

  if (url.pathname === '/api/lan') {
    // 过滤掉 VMware / VirtualBox / Hyper-V 之类的虚拟网卡，优先给真实局域网地址
    const SKIP = /vmware|virtualbox|vethernet|hyper-v|wsl|docker|tailscale|zerotier|loopback/i;
    const addrs: string[] = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      if (SKIP.test(name)) continue;
      for (const net of list ?? []) {
        if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) addrs.push(net.address);
      }
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ addrs, port: PORT }));
    return;
  }

  let filePath = path.join(DIST, decodeURIComponent(url.pathname));
  if (!filePath.startsWith(DIST)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('dist/ 不存在，先运行 pnpm build');
    return;
  }
  const headers: Record<string, string> = { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream' };
  if (url.pathname.startsWith('/assets/')) headers['cache-control'] = 'public, max-age=31536000, immutable';
  else if (filePath.endsWith('index.html')) headers['cache-control'] = 'no-store';
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
});

// ---------- 房间 ----------

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode(): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(code)) return code;
  }
}

function createRoom(): Room {
  // 先不 start：等第二个人进来再随机先后手、发牌
  const room: Room = {
    code: newCode(),
    game: new Game(),
    seats: [
      { ws: null, token: newToken() },
      { ws: null, token: newToken() },
    ],
    hostSide: 0,
    lastActive: Date.now(),
  };
  rooms.set(room.code, room);
  console.log(`[room ${room.code}] 创建，当前房间数 ${rooms.size}`);
  return room;
}

function seatConnected(seat: Seat): boolean {
  return !!seat.ws && seat.ws.readyState === WebSocket.OPEN;
}

function snapshot(room: Room, side: Player) {
  return {
    ...buildSnapshot(room.game, side, room.code, seatConnected(room.seats[side === 0 ? 1 : 0])),
    token: room.seats[side].token,
    isHost: room.hostSide === side,
  };
}

function send(ws: WebSocket | null, data: unknown): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function broadcast(room: Room): void {
  room.lastActive = Date.now();
  send(room.seats[0].ws, snapshot(room, 0));
  send(room.seats[1].ws, snapshot(room, 1));
}

function opponentGone(room: Room, side: Player): boolean {
  return !seatConnected(room.seats[side === 0 ? 1 : 0]);
}

// ---------- WebSocket ----------

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

interface Client {
  room?: Room;
  side?: Player;
}

wss.on('connection', (ws: WebSocket) => {
  const client: Client = {};
  ws.on('message', (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (msg.t === 'create') {
      const room = createRoom();
      room.seats[0].ws = ws;
      client.room = room;
      client.side = 0;
      broadcast(room);
      return;
    }

    if (msg.t === 'join') {
      const now = Date.now();
      let tries = joinAttempts.get(ws);
      if (!tries || now > tries.resetAt) {
        tries = { count: 0, resetAt: now + 60_000 };
        joinAttempts.set(ws, tries);
      }
      tries.count++;
      if (tries.count > 20) {
        send(ws, { t: 'error', msg: '尝试过于频繁，请稍后再试' });
        ws.close(1008, 'rate limited');
        return;
      }

      const code = String(msg.code ?? '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { t: 'error', msg: '房间不存在或已过期' });
        return;
      }

      const token = typeof msg.token === 'string' ? msg.token : '';
      let seatIdx = token ? room.seats.findIndex((s) => s.token === token) : -1;

      if (seatIdx < 0) {
        if (room.game.started) {
          // 对局开始后座位属于固定玩家，第三个人进不来
          send(ws, { t: 'error', msg: '房间已满员' });
          return;
        }
        seatIdx = room.seats.findIndex((s) => !seatConnected(s));
        if (seatIdx < 0) {
          send(ws, { t: 'error', msg: '房间已满员' });
          return;
        }
        room.seats[seatIdx].token = newToken();
      }

      const prev = room.seats[seatIdx].ws;
      if (prev && prev !== ws) {
        try {
          prev.close(4001, 'seat taken');
        } catch {
          /* ignore */
        }
      }
      room.seats[seatIdx].ws = ws;
      client.room = room;
      client.side = seatIdx as Player;
      joinAttempts.delete(ws);
      room.lastActive = Date.now();
      if (seatConnected(room.seats[0]) && seatConnected(room.seats[1]) && !room.game.started) {
        room.game.start();
        console.log(`[room ${code}] 双方到齐，开始对局`);
      }
      console.log(`[room ${code}] 玩家 ${seatIdx} 加入${token ? '（断线重连）' : ''}`);
      broadcast(room);
      return;
    }

    const room = client.room;
    if (!room || client.side === undefined) {
      send(ws, { t: 'error', msg: '尚未进入房间' });
      return;
    }
    if (opponentGone(room, client.side)) {
      send(ws, { t: 'error', msg: '对手已掉线，对局暂停' });
      return;
    }

    if (msg.t === 'act') {
      const g = room.game;
      if (client.side !== g.current) {
        send(ws, { t: 'error', msg: '还没轮到你' });
        return;
      }
      const a = String(msg.a);
      const res =
        a === 'draw'
          ? g.drawAction()
          : a === 'end'
            ? g.endPlay()
            : a === 'play'
              ? g.playCard(Number(msg.uid))
              : { ok: false, msg: '未知操作' };
      if (!res.ok) send(ws, { t: 'error', msg: res.msg ?? '操作失败' });
      broadcast(room);
      return;
    }

    if (msg.t === 'respond') {
      const g = room.game;
      const w = g.window;
      if (!w) {
        send(ws, { t: 'error', msg: '现在没有响应窗口' });
        return;
      }
      if (client.side !== w.priority) {
        send(ws, { t: 'error', msg: '还没轮到你响应' });
        return;
      }
      const uid = msg.uid === null || msg.uid === undefined ? null : Number(msg.uid);
      const res = g.respond(uid);
      if (!res.ok) send(ws, { t: 'error', msg: res.msg ?? '响应无效' });
      broadcast(room);
      return;
    }

    if (msg.t === 'choose') {
      const g = room.game;
      const pd = g.pending;
      if (!pd) {
        send(ws, { t: 'error', msg: '现在没有待选择的效果' });
        return;
      }
      // 选目标的人不一定是当前回合玩家（例如恶灵骑士反弹、判定窗口里的猎人）
      if (client.side !== pd.player) {
        send(ws, { t: 'error', msg: '还没轮到你选择' });
        return;
      }
      const sel = Array.isArray(msg.sel) ? (msg.sel as unknown[]).map(Number) : [];
      const res = g.choose(sel);
      if (!res.ok) send(ws, { t: 'error', msg: res.msg ?? '选择无效' });
      broadcast(room);
      return;
    }

    if (msg.t === 'place') {
      const g = room.game;
      if (client.side !== g.current) {
        send(ws, { t: 'error', msg: '还没轮到你' });
        return;
      }
      const ok = g.place(Number(msg.x), Number(msg.y));
      if (!ok) {
        send(ws, { t: 'error', msg: '这里不能落子' });
        return;
      }
      broadcast(room);
      return;
    }

    if (msg.t === 'restart') {
      if (client.side !== room.hostSide) {
        send(ws, { t: 'error', msg: '只有房主能重开' });
        return;
      }
      const g = new Game();
      if (room.seats[0] && room.seats[1]) g.start();
      room.game = g;
      broadcast(room);
      return;
    }
  });

  ws.on('close', () => {
    joinAttempts.delete(ws);
    const room = client.room;
    if (!room || client.side === undefined) return;
    if (room.seats[client.side].ws === ws) room.seats[client.side].ws = null;
    console.log(`[room ${room.code}] 玩家 ${client.side} 离开`);
    if (!seatConnected(room.seats[0]) && !seatConnected(room.seats[1])) {
      rooms.delete(room.code);
      console.log(`[room ${room.code}] 双方都离开，房间解散`);
      return;
    }
    // 房主掉线：把房主身份静默转给还留在房间里的人
    if (room.hostSide === client.side) {
      const otherSide: Player = client.side === 0 ? 1 : 0;
      if (seatConnected(room.seats[otherSide])) room.hostSide = otherSide;
    }
    broadcast(room);
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const empty = !seatConnected(room.seats[0]) && !seatConnected(room.seats[1]);
    if (now - room.lastActive > ROOM_TTL_MS || empty) {
      rooms.delete(code);
      console.log(`[room ${code}] 过期回收`);
    }
  }
}, 60_000).unref();

server.listen(PORT, HOST, () => {
  console.log(`狼人杀十子棋服务器已启动： http://127.0.0.1:${PORT}`);
  console.log(`房间链接格式： http://<你的地址>:${PORT}/?room=XXXX`);
});

function shutdown(signal: string): void {
  console.log(`收到 ${signal}，关闭服务`);
  for (const client of wss.clients) client.close(1001, 'server shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
