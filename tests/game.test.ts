import assert from 'node:assert/strict';
import { Game, accelerationForRound } from '../src/game.ts';
import { SIZE } from '../src/board.ts';

// 加速：第 11/21/31/41 轮起 +1/+2/+3/+4
assert.equal(accelerationForRound(1), 0);
assert.equal(accelerationForRound(10), 0);
assert.equal(accelerationForRound(11), 1);
assert.equal(accelerationForRound(20), 1);
assert.equal(accelerationForRound(21), 2);
assert.equal(accelerationForRound(41), 4);
assert.equal(accelerationForRound(99), 4);

// 开局：先手 3 张、后手 4 张，牌堆 63 张
{
  const g = new Game(42);
  g.start();
  const first = g.firstPlayer;
  assert.equal(g.hands[first].length, 3, '先手 3 张');
  assert.equal(g.hands[first === 0 ? 1 : 0].length, 4, '后手 4 张');
  assert.equal(g.deck.length, 70 - 7);
  assert.equal(g.round, 1);
  assert.equal(g.phase, 'placing');
  assert.equal(g.stonesLeft, 1, '首轮基础落子 1');
}

// 一整局随机模拟：不崩溃、必然结束、手牌不超上限
{
  const g = new Game(2024);
  g.start();
  let guard = 0;
  while (g.phase !== 'over' && guard < 5000) {
    guard++;
    const empties = g.emptyCells();
    assert.ok(empties.length > 0, '对局未结束但棋盘已空');
    const pick = empties[Math.floor(Math.random() * empties.length)];
    const ok = g.place(pick.x, pick.y);
    assert.equal(ok, true, '合法空点必须能落子');
    if (g.phase !== 'placing') break;
    assert.ok(g.hands[0].length <= 7, '先手手牌不超 7');
    assert.ok(g.hands[1].length <= 7, '后手手牌不超 7');
  }
  assert.equal(g.phase, 'over', '对局应在 5000 步内结束');
  assert.ok(g.winner === 0 || g.winner === 1 || g.winner === 'draw');
  assert.ok(g.board.countStones(0) + g.board.countStones(1) > 0);
}

// 同一手连续落满后自动换手
{
  const g = new Game(7);
  g.start();
  const p = g.current;
  let placed = 0;
  for (let y = 0; y < SIZE && g.current === p; y++) {
    for (let x = 0; x < SIZE && g.current === p; x++) {
      if (g.place(x, y)) placed++;
    }
  }
  assert.equal(placed, 1, '首回合应只落 1 子');
  assert.notEqual(g.current, p, '落满后应换手');
  assert.equal(g.round, 1);
}

console.log('game.test.ts 全部通过');
