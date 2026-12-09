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
  assert.equal(created.t, 'state', '创建房间应返回状态');
  assert.equal(created.side, 0, '房主执黑');
  assert.match(created.code, /^[A-Z2-9]{4}$/, '房间码应为 4 位');
  assert.equal(created.waiting, true, '只有房主时还没开局');
  assert.equal(created.you.length, 0, '没开局不该发牌');

  const guest = await client();
  guest.send({ t: 'join', code: created.code });
  const joined = await guest.wait();
  assert.equal(joined.t, 'state', '加入房间应返回状态');
  assert.equal(joined.side, 1, '客人执白');
  assert.equal(joined.oppConnected, true);
  assert.equal(joined.waiting, false, '两人到齐后开局');
  assert.ok(joined.you.length >= 3, '开局后发牌');

  // 房主收到对手已连接
  const hostSeesPeer = await host.wait();
  assert.equal(hostSeesPeer.oppConnected, true, '房主应看到对手在线');

  // 先行方是随机的，按 current 决定谁先动
  const starterIsHost = joined.current === 0;
  const starter = starterIsHost ? host : guest;
  const second = starterIsHost ? guest : host;
  const starterSide = starterIsHost ? 0 : 1;
  const secondSide = starterIsHost ? 1 : 0;

  const mine = starterSide === 0 ? hostSeesPeer : joined;
  assert.equal(mine.side, starterSide);

  // 未轮到的人不能落子
  second.send({ t: 'place', x: 5, y: 5 });
  const err = await second.wait();
  assert.equal(err.t, 'error', '抢手应被拒绝');

  // 先行方结束出牌阶段，进入落子
  starter.send({ t: 'act', a: 'draw' });
  const s1 = await starter.wait();
  const s2 = await second.wait();
  assert.equal(s1.phase, 'placing', '结束出牌后进入落子');
  assert.equal(s2.phase, 'placing');

  // 落子，双方都收到更新
  starter.send({ t: 'place', x: 7, y: 7 });
  const a1 = await starter.wait();
  const a2 = await second.wait();
  assert.equal(a1.board[7 * 15 + 7], starterSide, '先手方落子');
  assert.equal(a2.board[7 * 15 + 7], starterSide, '对手也看到这颗子');
  assert.equal(a2.current, secondSide, '落子后轮到另一方');
  assert.equal(a2.phase, 'play', '对方进入出牌阶段');

  // 手牌只暴露张数（平民自动弃 2 摸 3 会让张数有浮动）
  const starterView = starterSide === 0 ? a1 : a2;
  const secondView = starterSide === 0 ? a2 : a1;
  assert.ok(starterView.you.length >= 4, '先手至少 4 张');
  assert.ok(secondView.you.length >= 4, '后手至少 4 张');
  assert.equal(starterView.oppCount, secondView.you.length, '只拿得到对手张数');
  assert.equal(secondView.oppCount, starterView.you.length);

  // 另一方结束出牌后落子
  second.send({ t: 'act', a: 'draw' });
  await second.wait();
  await starter.wait();
  second.send({ t: 'place', x: 8, y: 8 });
  const b1 = await second.wait();
  const b2 = await starter.wait();
  assert.equal(b1.board[8 * 15 + 8], secondSide, '后手方落子');
  assert.equal(b2.current, starterSide, '又回到先手方');

  // 记录里已经有过对局内容；记住双方座位令牌
  const guestToken = joined.token;
  assert.ok(guestToken, '客人拿到了座位令牌');

  // 客人掉线：房主看到对手已掉线
  guest.close();
  const offline = await host.wait();
  assert.equal(offline.oppConnected, false, '对手掉线');

  // 第三个玩家进不来
  const third = await client();
  third.send({ t: 'join', code: created.code });
  const full = await third.wait();
  assert.equal(full.t, 'error', '第三人应被拒绝');
  assert.match(full.msg, /满/);

  // 掉线玩家用令牌重连：回到原座位，棋盘和记录都在
  const back = await client();
  back.send({ t: 'join', code: created.code, token: guestToken });
  const resumed = await back.wait();
  assert.equal(resumed.side, 1, '回到原来的座位');
  assert.equal(resumed.oppConnected, true, '重连后双方在线');
  assert.ok(resumed.log.length > 0, '能看到之前的对局记录');
  assert.equal(resumed.board[7 * 15 + 7], starterSide, '棋盘状态保留');
  await host.wait();

  // 房主离开：房间不散，房主身份静默转给留下的人
  const hostToken = created.token;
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

