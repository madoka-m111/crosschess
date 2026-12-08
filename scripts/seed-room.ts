/** 造一个进行中的房间用于截图：两个客户端对下 40 手，然后客人退出、房主留守。 */
const URL = process.env.WS_URL ?? 'ws://127.0.0.1:8787/ws';

function client() {
  const ws = new WebSocket(URL);
  const inbox: any[] = [];
  const waiters: ((m: any) => void)[] = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    const w = waiters.shift();
    if (w) w(msg);
    else inbox.push(msg);
  });
  return {
    send: (d: unknown) => ws.send(JSON.stringify(d)),
    next: () =>
      new Promise<any>((res, rej) => {
        if (inbox.length) return res(inbox.shift());
        const t = setTimeout(() => rej(new Error('timeout')), 5000);
        waiters.push((m) => {
          clearTimeout(t);
          res(m);
        });
      }),
    open: () => new Promise<void>((res) => ws.addEventListener('open', () => res())),
    close: () => ws.close(),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const host = client();
  await host.open();
  host.send({ t: 'create' });
  let state = await host.next();

  const guest = client();
  await guest.open();
  guest.send({ t: 'join', code: state.code });
  let gView = await guest.next();
  state = await host.next();

  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  for (let move = 0; move < 40; move++) {
    if (state.phase === 'over') break;
    if (state.window || gView.window) {
      if (state.window?.you) host.send({ t: 'respond', uid: null });
      else if (gView.window?.you) guest.send({ t: 'respond', uid: null });
      state = await host.next();
      gView = await guest.next();
      continue;
    }
    const mover = state.current === 0 ? host : guest;
    const moverView = state.current === 0 ? state : gView;
    if (state.phase === 'play') {
      mover.send({ t: 'act', a: moverView.canDraw ? 'draw' : 'end' });
      state = await host.next();
      gView = await guest.next();
      if (state.phase === 'over') break;
      continue;
    }
    const empties: number[] = [];
    state.board.forEach((c: number | null, i: number) => {
      if (c === null) empties.push(i);
    });
    if (!empties.length) break;
    const idx = empties[Math.floor(rnd() * empties.length)];
    mover.send({ t: 'place', x: idx % 15, y: Math.floor(idx / 15) });
    state = await host.next();
    gView = await guest.next();
    if (state.phase === 'over') break;
    await sleep(5);
  }

  // 让最终停在被截图一方的出牌阶段（客人执白，所以把黑方这一回合走完）
  while (state.current === 0 && state.phase !== 'over') {
    if (state.phase === 'play') {
      host.send({ t: 'act', a: 'draw' });
      state = await host.next();
      gView = await guest.next();
      continue;
    }
    if (state.phase !== 'placing') break;
    const empties: number[] = [];
    state.board.forEach((c: number | null, i: number) => {
      if (c === null) empties.push(i);
    });
    if (!empties.length) break;
    const idx = empties[Math.floor(rnd() * empties.length)];
    host.send({ t: 'place', x: idx % 15, y: Math.floor(idx / 15) });
    state = await host.next();
    gView = await guest.next();
  }

  console.log(`ROOM=${state.code}`);
  console.log(`MOVES=${state.board.filter((c: number | null) => c !== null).length}`);
  console.log(`PHASE=${state.phase} ROUND=${state.round}`);
  guest.close();
  setInterval(() => {}, 1000);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

