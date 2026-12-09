/** 房间服务器联调测试：需要先启动 `pnpm serve`。 */
import assert from 'node:assert/strict';

const URL = process.env.WS_URL ?? 'ws://127.0.0.1:8787/ws';

interface Client {
  ws: WebSocket;
  inbox: any[];
  wait(): Promise<any>;
  send(data: unknown): void;
  close(): void;
}

function client(): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL);
    const inbox: any[] = [];
    const waiters: ((m: any) => void)[] = [];

    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      const waiter = waiters.shift();
      if (waiter) waiter(msg);
      else inbox.push(msg);
    });

    const api: Client = {
      ws,
      inbox,
      wait() {
        if (inbox.length) return Promise.resolve(inbox.shift());
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('等待服务器消息超时')), 5000);
          waiters.push((m) => {
            clearTimeout(timer);
            res(m);
          });
        });
      },
      send(data) {
        ws.send(JSON.stringify(data));
      },
      close() {
        ws.close();
      },
    };

    ws.addEventListener('open', () => resolve(api));
    ws.addEventListener('error', (e) => reject(new Error(`WebSocket 连接失败：${String(e)}`)));
  });
}

async function main(): Promise<void> {
  const host = await client();
  host.send({ t: 'create' });
  const created = await host.wait();
  assert.equal(created.t, 'state');
  assert.equal(created.side, 0, '房主执黑');
  assert.match(created.code, /^[A-Z2-9]{4}$/, '房间码 4 位');
  assert.equal(created.waiting, true, '只有房主时还没开局');
  assert.equal(created.you.length, 0, '没开局不发牌');
  assert.equal(created.isHost, true);

  const guest = await client();
  guest.send({ t: 'join', code: created.code });
  const joined = await guest.wait();
  assert.equal(joined.side, 1, '客人执白');
  assert.equal(joined.waiting, false, '两人到齐开局');
  assert.ok(joined.you.length >= 4, '开局发牌');
  const hostJoined = await host.wait();
  const hostToken = created.token;
  const guestToken = joined.token;
  assert.ok(guestToken, '客人有座位令牌');

  // 双方各自的最新视图
  let views: [any, any] = [hostJoined, joined];

  const readBoth = async (): Promise<void> => {
    views = [await host.wait(), await guest.wait()];
  };

  const act = async (side: 0 | 1, view: any): Promise<void> => {
    const c = side === 0 ? host : guest;
    if (view.pending && view.pending.you) {
      const sel = view.you.slice(0, Math.max(view.pending.min, 1)).map((x: any) => x.uid);
      c.send({ t: 'choose', sel });
      await readBoth();
      return;
    }
    if (view.phase === 'play') {
      c.send({ t: 'act', a: 'draw' });
      await readBoth();
      return;
    }
    if (view.phase === 'placing') {
      const board: (0 | 1 | null)[] = view.board;
      const idx = board.findIndex((x) => x === null);
      c.send({ t: 'place', x: idx % 15, y: Math.floor(idx / 15) });
      await readBoth();
    }
  };

  // 自动走几步，覆盖出牌阶段 / 落子 / 可能的弃牌选择
  for (let i = 0; i < 14; i++) {
    const pendView = views.find((v) => v && v.pending && v.pending.you);
    if (pendView) {
      await act(views.indexOf(pendView) as 0 | 1, pendView);
      continue;
    }
    const view = views[0];
    if (!view || view.phase === 'over') break;
    if (view.phase !== 'play' && view.phase !== 'placing') break;
    await act(view.current as 0 | 1, view);
  }

  const stoneCount = views[0].board.filter((x: unknown) => x !== null).length;
  assert.ok(stoneCount >= 2, '双方都落下过棋子');
  assert.ok(views[0].log.length > 0, '有对局记录');

  // 客人掉线：房主看到对手已掉线
  guest.close();
  const offline = await host.wait();
  assert.equal(offline.oppConnected, false, '对手掉线');

  // 第三个玩家进不来
  const third = await client();
  third.send({ t: 'join', code: created.code });
  const full = await third.wait();
  assert.equal(full.t, 'error', '第三人被拒绝');
  assert.match(full.msg, /满/);

  // 掉线玩家用令牌重连：回到原座位，棋盘和记录都在
  const back = await client();
  back.send({ t: 'join', code: created.code, token: guestToken });
  const resumed = await back.wait();
  assert.equal(resumed.side, 1, '回到原来的座位');
  assert.equal(resumed.oppConnected, true, '重连后双方在线');
  assert.ok(resumed.log.length > 0, '能看到之前的对局记录');
  assert.equal(resumed.board.filter((x: unknown) => x !== null).length, stoneCount, '棋盘状态保留');
  await host.wait();

  // 房主离开：房间不散，房主身份静默转给留下的人
  host.close();
  const guestSeesHostGone = await back.wait();
  assert.equal(guestSeesHostGone.oppConnected, false, '留下的人看到对手掉线');
  assert.equal(guestSeesHostGone.isHost, true, '房主转给留下的人');

  // 原房主用令牌回来，房主不会转回去
  const hostBack = await client();
  hostBack.send({ t: 'join', code: created.code, token: hostToken });
  const hostReturned = await hostBack.wait();
  assert.equal(hostReturned.side, 0, '回到原来的座位');
  assert.equal(hostReturned.isHost, false, '房主仍然是留下的人');
  await back.wait();

  // 两人都离开后房间解散
  hostBack.close();
  back.close();
  await new Promise((r) => setTimeout(r, 400));
  const late = await client();
  late.send({ t: 'join', code: created.code });
  const gone = await late.wait();
  assert.equal(gone.t, 'error', '房间已解散');
  assert.match(gone.msg, /不存在/);

  third.close();
  late.close();
  console.log('room.test.ts 全部通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
