import assert from 'node:assert/strict';
import { Game, accelerationForRound, HAND_LIMIT } from '../src/game.ts';
import { SIZE } from '../src/board.ts';
import { makeCard } from '../src/cards.ts';

// 加速：第 11/21/31/41 轮起 +1/+2/+3/+4
assert.equal(accelerationForRound(1), 0);
assert.equal(accelerationForRound(10), 0);
assert.equal(accelerationForRound(11), 1);
assert.equal(accelerationForRound(20), 1);
assert.equal(accelerationForRound(21), 2);
assert.equal(accelerationForRound(41), 4);
assert.equal(accelerationForRound(99), 4);

/** 找一个黑方先行的种子，方便测试。 */
function freshGame(): Game {
  for (let seed = 1; seed < 500; seed++) {
    const g = new Game(seed);
    g.start();
    if (g.firstPlayer === 0) return g;
  }
  throw new Error('找不到合适的种子');
}

function give(g: Game, id: string, times = 1): void {
  for (let i = 0; i < times; i++) g.hands[g.current].push(makeCard(id));
}

// 开局：进入出牌阶段，先手 3 张 / 后手 4 张
{
  const g = freshGame();
  assert.equal(g.phase, 'play');
  assert.equal(g.hands[0].length, 3);
  assert.equal(g.hands[1].length, 4);
  assert.equal(g.deck.length, 63);
  assert.equal(g.playBudget, 1);
  assert.equal(g.canDraw(), true);
  assert.equal(g.canEndPlay(), true);
}

// 摸一张后进入落子阶段，落 1 子后换手
{
  const g = freshGame();
  assert.equal(g.drawAction().ok, true);
  assert.equal(g.phase, 'placing');
  assert.equal(g.stonesLeft, 1);
  assert.equal(g.canDraw(), false, '出牌阶段结束后不能再摸');
  assert.equal(g.place(0, 0), true);
  assert.equal(g.current, 1);
  assert.equal(g.phase, 'play');
}

// 狼人 +1 子、狼王 +4 子
{
  const g = freshGame();
  give(g, 'werewolf');
  give(g, 'wolfKing');
  const uids = g.hands[0].slice(-2).map((c) => c.uid);
  assert.equal(g.playCard(uids[0]).ok, true);
  assert.equal(g.playCard(uids[1]).ok, false, '每回合默认只能出 1 张');
  g.endPlay();
  assert.equal(g.stonesLeft, 1 + 1 + 0, '狼人 +1');
}

{
  const g = freshGame();
  give(g, 'wolfKing');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  g.endPlay();
  assert.equal(g.stonesLeft, 5, '基础 1 + 狼王 4');
}

// 蚀时狼妃：摸 1 张，并且还能再出 1 张
{
  const g = freshGame();
  const before = g.hands[0].length;
  give(g, 'timeWolf');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.hands[0].length, before + 1, '打出 1 张又摸 1 张，净 +1');
  assert.equal(g.playBudget, 2, '蚀时狼妃之后还能再出 2 张');
  give(g, 'werewolf');
  const uid2 = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid2).ok, true);
  assert.equal(g.playBudget, 1, '用掉一张后还剩 1 次');
}

// 丘比特：下两个自己的回合出牌数 +1
{
  const g = freshGame();
  give(g, 'cupid');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.cupidTurns[0], 2);
  g.endPlay();
  g.place(0, 0);
  assert.equal(g.current, 1);
  g.endPlay();
  g.place(1, 0);
  assert.equal(g.current, 0);
  assert.equal(g.playBudget, 2, '丘比特生效：本回合可出 2 张');
}

// 噩梦之影：对方两回合不能用牌，但可以摸牌
{
  const g = freshGame();
  give(g, 'nightmare');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  g.endPlay();
  g.place(0, 0);
  assert.equal(g.current, 1);
  assert.equal(g.turnNoCard, true);
  assert.equal(g.canDraw(), true);
  give(g, 'werewolf');
  const enemyCard = g.hands[1][g.hands[1].length - 1].uid;
  assert.equal(g.playCard(enemyCard).ok, false, '被噩梦之影封住');
}

// 血月使徒：双方只能出贪牌，且不能摸牌
{
  const g = freshGame();
  give(g, 'bloodMoon');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  g.endPlay();
  g.place(0, 0);
  assert.equal(g.current, 1);
  assert.equal(g.turnOnlyTan, true);
  assert.equal(g.canDraw(), false, '血月下不能摸牌');
  give(g, 'seer'); // 义牌
  const yiCard = g.hands[1][g.hands[1].length - 1].uid;
  assert.equal(g.playCard(yiCard).ok, false, '只能出贪牌');
  give(g, 'werewolf');
  const tanCard = g.hands[1][g.hands[1].length - 1].uid;
  assert.equal(g.playCard(tanCard).ok, true, '贪牌可以出');
}

// 定序王子：落子后获得额外回合，轮数不变
{
  const g = freshGame();
  give(g, 'prince');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  g.endPlay();
  const roundBefore = g.round;
  g.place(0, 0);
  assert.equal(g.current, 0, '还是自己的回合');
  assert.equal(g.round, roundBefore, '额外回合不计入轮数');
  assert.equal(g.phase, 'play');
}

// 魔术师：交换双方手牌
{
  const g = freshGame();
  const mineBefore = g.hands[0].map((c) => c.defId).join(',');
  const theirsBefore = g.hands[1].map((c) => c.defId).join(',');
  give(g, 'magician');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.hands[0].map((c) => c.defId).join(','), theirsBefore);
  assert.equal(g.hands[1].map((c) => c.defId).join(','), mineBefore);
}

// 猎魔人：对方弃光贪牌
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf'), makeCard('seer')];
  give(g, 'demonHunter');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.hands[1].length, 1, '贪牌被弃，义牌留下');
  assert.equal(g.hands[1][0].defId, 'seer');
}

// 未实现的牌不能出
{
  const g = freshGame();
  give(g, 'witch');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  const res = g.playCard(uid);
  assert.equal(res.ok, false);
  assert.match(res.msg ?? '', /还没实现/);
}

// 手牌上限
{
  const g = freshGame();
  g.hands[0] = Array.from({ length: 10 }, () => makeCard('werewolf'));
  g.endPlay();
  g.place(0, 0);
  assert.equal(g.hands[0].length <= HAND_LIMIT, true);
}

// 一整局随机模拟：不崩溃、必然结束
{
  const g = new Game(2024);
  g.start();
  let guard = 0;
  while (g.phase !== 'over' && guard < 8000) {
    guard++;
    if (g.phase === 'play') {
      g.endPlay();
      continue;
    }
    if (g.phase !== 'placing') break;
    const empties = g.emptyCells();
    if (!empties.length) break;
    const pick = empties[Math.floor(Math.random() * empties.length)];
    assert.equal(g.place(pick.x, pick.y), true);
    assert.ok(g.hands[0].length <= 7);
    assert.ok(g.hands[1].length <= 7);
  }
  assert.equal(g.phase, 'over');
  assert.ok(g.winner === 0 || g.winner === 1 || g.winner === 'draw');
}

// 基础落子与棋盘尺寸仍然正常
{
  const g = freshGame();
  assert.equal(g.board.size, SIZE);
  g.endPlay();
  assert.equal(g.stonesLeft, 1);
}

console.log('game.test.ts 全部通过');
