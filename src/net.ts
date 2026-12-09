/**
 * 房间传输层。两种实现共用同一套快照协议：
 * - WsRoom：连自建房间服务器（服务端权威）
 * - PeerRoom：PeerJS 公共信令 + WebRTC 直连（零后端，用于 B站 Toy 这类纯静态托管）
 */

import Peer, { type DataConnection } from 'peerjs';
import { Game } from './game.ts';
import { buildSnapshot, type Snapshot } from './protocol.ts';

export interface RoomHandlers {
  onState(state: Snapshot): void;
  onError(msg: string): void;
  onClose(msg: string): void;
}

export interface RoomClient {
  create(): void;
  join(code: string, token?: string): void;
  place(x: number, y: number): void;
  draw(): void;
  endPlay(): void;
  playCard(uid: number): void;
  choose(sel: number[]): void;
  respond(uid: number | null): void;
  restart(): void;
  close(): void;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeCode(): string {
  let code = '';
  for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return code;
}

const peerId = (code: string): string => `cc${code}`;

function peerErrorText(err: { type?: string; message?: string }): string {
  switch (err.type) {
    case 'unavailable-id':
      return '房间码被占用，再试一次';
    case 'peer-unavailable':
      return '房间不存在，检查一下房间码';
    case 'network':
    case 'server-error':
    case 'socket-error':
      return '信令服务器连接失败，检查网络后重试';
    default:
      return err.message ?? '连接出错';
  }
}

// ---------------- WebSocket（自建服务器） ----------------

export class WsRoom implements RoomClient {
  private ws: WebSocket;
  private queue: unknown[] = [];
  private closed = false;

  constructor(private handlers: RoomHandlers) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws.addEventListener('open', () => {
      for (const item of this.queue) this.ws.send(JSON.stringify(item));
      this.queue = [];
    });
    this.ws.addEventListener('message', (ev) => {
      let msg: Snapshot | { t: 'error'; msg: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.t === 'state') this.handlers.onState(msg);
      else if (msg.t === 'error') this.handlers.onError(msg.msg);
    });
    this.ws.addEventListener('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.handlers.onClose('与服务器的连接已断开，刷新页面可重连');
    });
  }

  send(data: unknown): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data));
    else this.queue.push(data);
  }

  create(): void {
    this.send({ t: 'create' });
  }

  join(code: string, token?: string): void {
    this.send({ t: 'join', code, token });
  }

  place(x: number, y: number): void {
    this.send({ t: 'place', x, y });
  }

  draw(): void {
    this.send({ t: 'act', a: 'draw' });
  }

  endPlay(): void {
    this.send({ t: 'act', a: 'end' });
  }

  playCard(uid: number): void {
    this.send({ t: 'act', a: 'play', uid });
  }

  choose(sel: number[]): void {
    this.send({ t: 'choose', sel });
  }

  respond(uid: number | null): void {
    this.send({ t: 'respond', uid });
  }

  restart(): void {
    this.send({ t: 'restart' });
  }

  close(): void {
    this.closed = true;
    this.ws.close();
  }
}

// ---------------- WebRTC（零后端） ----------------

export class PeerRoom implements RoomClient {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private game: Game | null = null;
  private isHost = false;
  private code = '';
  private lastGuestState: Snapshot | null = null;

  constructor(private handlers: RoomHandlers) {}

  private newPeer(id?: string): Peer {
    const peer = id ? new Peer(id) : new Peer();
    peer.on('error', (err: { type?: string; message?: string }) => this.handlers.onError(peerErrorText(err)));
    peer.on('disconnected', () => {
      try {
        peer.reconnect();
      } catch {
        /* 已经销毁 */
      }
    });
    return peer;
  }

  create(): void {
    this.isHost = true;
    this.code = makeCode();
    this.peer?.destroy();
    this.peer = this.newPeer(peerId(this.code));

    this.peer.on('open', () => {
      // 先建一个未开局的 Game，等对手连上再发牌
      this.game = new Game();
      this.push();
    });

    this.peer.on('connection', (conn) => {
      if (this.conn && this.conn.open) {
        conn.close();
        return;
      }
      this.conn = conn;
      conn.on('open', () => {
        if (this.game && !this.game.started) this.game.start();
        this.push();
      });
      conn.on('close', () => {
        this.conn = null;
        this.push();
      });
      conn.on('data', (raw) => this.onHostData(raw));
    });
  }

  join(code: string, _token?: string): void {
    this.isHost = false;
    this.code = code;
    this.peer?.destroy();
    this.peer = this.newPeer();
    this.peer.on('open', () => {
      const conn = this.peer!.connect(peerId(code), { reliable: true });
      this.conn = conn;
      conn.on('open', () => this.handlers.onError(''));
      conn.on('data', (raw) => {
        const msg = typeof raw === 'string' ? safeParse(raw) : null;
        if (!msg) return;
        if (msg.t === 'state') {
          this.lastGuestState = msg as unknown as Snapshot;
          this.handlers.onState(msg as unknown as Snapshot);
        } else if (msg.t === 'error') this.handlers.onError(String(msg.msg ?? '操作失败'));
      });
      conn.on('close', () => {
        // P2P 房主离开后无法重连，至少把界面对手标记为掉线，而不是继续假装在棋局里
        if (this.lastGuestState) {
          this.handlers.onState({ ...this.lastGuestState, oppConnected: false });
        }
        this.handlers.onClose('与房主的连接已断开');
      });
    });
  }

  private onHostData(raw: unknown): void {
    const msg = typeof raw === 'string' ? safeParse(raw) : null;
    if (!msg || !this.game) return;
    if (msg.t === 'place') {
      if (this.game.current !== 1) return;
      if (this.game.place(Number(msg.x), Number(msg.y))) this.push();
      return;
    }
    if (msg.t === 'respond') {
      const w = this.game.window;
      if (!w || w.priority !== 1) {
        this.sendToGuest({ t: 'error', msg: '还没轮到你响应' });
        return;
      }
      const uid = msg.uid === null || msg.uid === undefined ? null : Number(msg.uid);
      const res = this.game.respond(uid);
      if (!res.ok) this.sendToGuest({ t: 'error', msg: res.msg ?? '响应无效' });
      this.push();
      return;
    }
    if (msg.t === 'choose') {
      const pd = this.game.pending;
      if (!pd || pd.player !== 1) {
        this.sendToGuest({ t: 'error', msg: '还没轮到你选择' });
        return;
      }
      const sel = Array.isArray(msg.sel) ? (msg.sel as unknown[]).map(Number) : [];
      const res = this.game.choose(sel);
      if (!res.ok) this.sendToGuest({ t: 'error', msg: res.msg ?? '选择无效' });
      this.push();
      return;
    }
    if (msg.t === 'act') {
      if (this.game.current !== 1) {
        this.sendToGuest({ t: 'error', msg: '还没轮到你' });
        return;
      }
      const a = String(msg.a);
      const res =
        a === 'draw'
          ? this.game.drawAction()
          : a === 'end'
            ? this.game.endPlay()
            : a === 'play'
              ? this.game.playCard(Number(msg.uid))
              : { ok: false, msg: '未知操作' };
      if (!res.ok) this.sendToGuest({ t: 'error', msg: res.msg ?? '操作失败' });
      this.push();
    }
  }

  private sendToGuest(data: unknown): void {
    if (this.conn?.open) this.conn.send(JSON.stringify(data));
  }

  /** 房主：把最新快照发给自己和对手。 */
  private push(): void {
    if (!this.game) return;
    const connected = !!this.conn?.open;
    this.handlers.onState(buildSnapshot(this.game, 0, this.code, connected));
    if (connected) {
      this.conn!.send(JSON.stringify(buildSnapshot(this.game, 1, this.code, true)));
    }
  }

  place(x: number, y: number): void {
    if (!this.isHost) {
      if (this.conn?.open) this.conn.send(JSON.stringify({ t: 'place', x, y }));
      return;
    }
    if (!this.game) return;
    if (this.game.current !== 0) {
      this.handlers.onError('还没轮到你');
      return;
    }
    if (this.game.place(x, y)) this.push();
  }

  restart(): void {
    if (!this.isHost || !this.game) return;
    this.game = new Game();
    if (this.conn?.open) this.game.start();
    this.push();
  }

  private hostAction(fn: (g: Game) => { ok: boolean; msg?: string }): void {
    if (!this.game) return;
    if (this.game.current !== 0) {
      this.handlers.onError('还没轮到你');
      return;
    }
    const res = fn(this.game);
    if (!res.ok) this.handlers.onError(res.msg ?? '操作失败');
    this.push();
  }

  draw(): void {
    if (!this.isHost) {
      this.sendToGuest({ t: 'act', a: 'draw' });
      return;
    }
    this.hostAction((g) => g.drawAction());
  }

  endPlay(): void {
    if (!this.isHost) {
      this.sendToGuest({ t: 'act', a: 'end' });
      return;
    }
    this.hostAction((g) => g.endPlay());
  }

  playCard(uid: number): void {
    if (!this.isHost) {
      this.sendToGuest({ t: 'act', a: 'play', uid });
      return;
    }
    this.hostAction((g) => g.playCard(uid));
  }

  choose(sel: number[]): void {
    if (!this.isHost) {
      this.sendToGuest({ t: 'choose', sel });
      return;
    }
    if (!this.game) return;
    if (!this.game.pending || this.game.pending.player !== 0) {
      this.handlers.onError('现在不该你选择');
      return;
    }
    const res = this.game.choose(sel);
    if (!res.ok) this.handlers.onError(res.msg ?? '选择无效');
    this.push();
  }

  respond(uid: number | null): void {
    if (!this.isHost) {
      this.sendToGuest({ t: 'respond', uid });
      return;
    }
    // 响应权按窗口优先级判断，和“当前回合玩家”无关
    const w = this.game?.window;
    if (!this.game || !w || w.priority !== 0) {
      this.handlers.onError('还没轮到你响应');
      return;
    }
    const res = this.game.respond(uid);
    if (!res.ok) this.handlers.onError(res.msg ?? '响应无效');
    this.push();
  }

  close(): void {
    this.conn?.close();
    this.conn = null;
    this.peer?.destroy();
    this.peer = null;
  }
}

function safeParse(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function createRoomClient(mode: string, handlers: RoomHandlers): RoomClient {
  return mode === 'peer' ? new PeerRoom(handlers) : new WsRoom(handlers);
}
