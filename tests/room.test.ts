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

  const guest = await client();
  guest.send({ t: 'join', code: created.code });
  const joined = await guest.wait();
  assert.equal(joined.t, 'state', '加入房间应返回状态');
  assert.equal(joined.side, 1, '客人执白');
  assert.equal(joined.oppConnected, true);

  // 房主收到对手已连接
  const hostSeesPeer = await host.wait();
  assert.equal(hostSeesPeer.oppConnected, true, '房主应看到对手在线');

  // 未轮到的人不能落子
  guest.send({ t: 'place', x: 5, y: 5 });
  const err = await guest.wait();
  assert.equal(err.t, 'error', '抢手应被拒绝');

  // 房主结束出牌阶段，进入落子
  host.send({ t: 'act', a: 'end' });
  const hostPlay = await host.wait();
  const guestPlay = await guest.wait();
  assert.equal(hostPlay.phase, 'placing', '结束出牌后进入落子');
  assert.equal(guestPlay.phase, 'placing');

  // 房主落子，双方都收到更新
  host.send({ t: 'place', x: 7, y: 7 });
  const hostState = await host.wait();
  const guestState = await guest.wait();
  assert.equal(hostState.board[7 * 15 + 7], 0, '房主落黑子');
  assert.equal(guestState.board[7 * 15 + 7], 0, '对手也应看到黑子');
  assert.equal(guestState.current, 1, '落子后轮到白方');
  assert.equal(guestState.you.length, 4, '白方手牌 4 张');
  assert.equal(hostState.oppCount, 4, '黑方只拿到对手手牌数量');
  assert.equal(hostState.you.length, 3, '黑方手牌 3 张');
  assert.equal(guestState.phase, 'play', '白方进入出牌阶段');

  // 白方结束出牌阶段后落子
  guest.send({ t: 'act', a: 'end' });
  await guest.wait();
  await host.wait();
  guest.send({ t: 'place', x: 8, y: 8 });
  const g2 = await guest.wait();
  const h2 = await host.wait();
  assert.equal(g2.board[8 * 15 + 8], 1, '白子落下');
  assert.equal(h2.current, 0, '回到黑方');

  // 房间已满时第三人进不来
  const third = await client();
  third.send({ t: 'join', code: created.code });
  const full = await third.wait();
  assert.equal(full.t, 'error', '第三人应被拒绝');
  assert.match(full.msg, /满/);

  host.close();
  guest.close();
  third.close();
  console.log('room.test.ts 全部通过');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
