import assert from 'node:assert/strict';
import { Game, accelerationForRound, HAND_LIMIT } from '../src/game.ts';
import { SIZE } from '../src/board.ts';
import { makeCard, CARD_BY_ID } from '../src/cards.ts';
import { buildSnapshot } from '../src/protocol.ts';

// 加速：第 11/21/31/41 轮起 +1/+2/+3/+4
assert.equal(accelerationForRound(1), 0);
assert.equal(accelerationForRound(10), 0);
assert.equal(accelerationForRound(11), 1);
assert.equal(accelerationForRound(20), 1);
assert.equal(accelerationForRound(21), 2);
assert.equal(accelerationForRound(41), 4);
assert.equal(accelerationForRound(99), 4);

/** 找一个黑方先行的种子，保留原始手牌。 */
function rawGame(): Game {
  for (let seed = 1; seed < 500; seed++) {
    const g = new Game(seed);
    g.start();
    if (g.firstPlayer === 0) return g;
  }
  throw new Error('找不到合适的种子');
}

const isReaction = (c: { defId: string }): boolean => CARD_BY_ID[c.defId].timing === 'reaction';

/** 默认把术牌从双方手牌里抽掉，避免普通用例意外触发响应窗口。 */
function freshGame(): Game {
  const g = rawGame();
  g.hands[0] = g.hands[0].filter((c) => !isReaction(c));
  g.hands[1] = g.hands[1].filter((c) => !isReaction(c));
  return g;
}

/** 走到落子阶段：能摸就先摸，摸不了再结束出牌。 */
function toPlacing(g: Game): void {
  if (g.canDraw()) g.drawAction();
  if (g.phase === 'play') g.endPlay();
}

function give(g: Game, id: string, times = 1): void {
  for (let i = 0; i < times; i++) g.hands[g.current].push(makeCard(id));
}

// 开局：进入出牌阶段，先手 3 张 / 后手 4 张
{
  const g = rawGame();
  assert.equal(g.phase, 'play');
  assert.equal(g.hands[0].length, 4);
  assert.equal(g.hands[1].length, 6);
  assert.equal(g.deck.length, 60);
  assert.equal(g.playBudget, 1);
  assert.equal(g.canDraw(), true);
  assert.equal(g.canEndPlay(), false, '开局必须先出牌或摸牌');
  assert.equal(g.endPlay().ok, false, '直接落子会被拒绝');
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
  toPlacing(g);
  assert.equal(g.stonesLeft, 1 + 1 + 0, '狼人 +1');
}

{
  const g = freshGame();
  give(g, 'wolfKing');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  toPlacing(g);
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
  assert.equal(g.playBudget, 0, '普通出牌次数已用完');
  assert.equal(g.extraCards, 2, '狼妃给 2 张额外额度');
  give(g, 'werewolf');
  const uid2 = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid2).ok, true);
  assert.equal(g.extraCards, 1, '用掉一张额度');
}

// 丘比特：接下来两个回合可以额外出牌或摸牌
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 2;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('cupid'), makeCard('werewolf')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.cupidTurns[0], 2);
  if (g.phase === 'play') g.endPlay();
  assert.equal(g.phase, 'placing');
  g.place(0, 0);
  assert.equal(g.current, 1);
  toPlacing(g);
  g.place(1, 0);
  assert.equal(g.current, 0);
  assert.equal(g.cupidTurns[0], 1, '进入丘比特生效的回合');
  assert.equal(g.actionsLeft, 2, '本回合有两次动作');

  assert.equal(g.drawAction().ok, true, '先摸一张');
  assert.equal(g.phase, 'play', '摸完还能继续行动');
  assert.equal(g.actionsLeft, 1);
  const playable = g.hands[0].find((c) => g.canPlay(c.uid))!;
  assert.ok(playable, '还有牌可出');
  assert.equal(g.playCard(playable.uid).ok, true, '再出一张牌');
  assert.equal(g.actionsLeft, 0);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'placing');
}

// 噩梦之影：对方两回合不能用牌，但可以摸牌
{
  const g = freshGame();
  give(g, 'nightmare');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  toPlacing(g);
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
  toPlacing(g);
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
  toPlacing(g);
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

// 女巫：选对方棋子消除
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.board.place(4, 4, 1);
  give(g, 'witch');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.ok(g.pending, '女巫需要选目标');
  assert.equal(g.choose([3 * 16 + 3, 4 * 16 + 4]).ok, true);
  assert.equal(g.board.get(3, 3), null);
  assert.equal(g.board.get(4, 4), null);
  assert.equal(g.pending, null);
}

// 白狼王：先选自己的子，再选对方的子
{
  const g = freshGame();
  g.board.place(1, 1, 0);
  g.board.place(2, 2, 0);
  g.board.place(5, 5, 1);
  give(g, 'whiteWolfKing');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.choose([1 * 16 + 1]).ok, true);
  assert.equal(g.pending?.kind, 'enemyStones');
  assert.equal(g.choose([5 * 16 + 5]).ok, true);
  assert.equal(g.board.get(1, 1), null);
  assert.equal(g.board.get(5, 5), null);
  assert.equal(g.board.get(2, 2), 0, '另一颗自己的子还在');
}

// 狼美人：指定对方一张义/贪牌，下回合只能出它
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf'), makeCard('rook')];
  give(g, 'wolfBeauty');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  const target = g.hands[1][0].uid;
  assert.equal(g.choose([target]).ok, true);
  assert.equal(g.forcedCard[1], target);
  toPlacing(g);
  g.place(0, 0);
  assert.equal(g.canPlay(g.hands[1][1]?.uid ?? -1), false, '只能出被指定的那张');
}

// 奇迹商人：拿一张、还一张
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf'), makeCard('witch')];
  give(g, 'miracleMerchant');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  const target = g.hands[1][0].uid;
  assert.equal(g.choose([target]).ok, true);
  assert.equal(g.pending?.kind, 'ownCards');
  const giveBack = g.hands[0][0].uid;
  const before = g.hands[0].length;
  assert.equal(g.choose([giveBack]).ok, true);
  assert.equal(g.hands[0].length >= before - 1, true);
}

// 盗贼：拿对方两张
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf'), makeCard('witch'), makeCard('seer')];
  give(g, 'thief');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  const two = [g.hands[1][0].uid, g.hands[1][1].uid];
  assert.equal(g.choose(two).ok, true);
  assert.equal(g.hands[1].length, 1, '对方少了两张');
}

// 野孩子：对方是贪牌就额外落 4 子
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf')];
  give(g, 'wildChild');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.choose([g.hands[1][0].uid]).ok, true);
  toPlacing(g);
  assert.equal(g.stonesLeft, 5);
}

// 预言家：对方没有贪牌和咒狐时免费
{
  const g = freshGame();
  g.hands[1] = [makeCard('seer'), makeCard('witch')];
  give(g, 'seer');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  const before = g.playBudget;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.playBudget, before, '免费，不扣次数');
}

// 预言家展示到咒狐时，要占用出牌次数（不能因为是“丢掉咒狐后没咒狐”而免费）
{
  const g = freshGame();
  g.hands[1] = [makeCard('foxSpirit'), makeCard('seer')];
  give(g, 'seer');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  const before = g.playBudget;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.playBudget, before - 1, '有咒狐，占用次数');
  assert.equal(g.hands[1].some((c) => c.defId === 'foxSpirit'), false, '咒狐进弃牌堆');
  assert.equal(
    g.log.some((e) => e.text.includes('不占出牌次数')),
    false,
    '不应出现免费提示',
  );
}

// 暗恋者：把对方上回合的子变成自己的
{
  const g = freshGame();
  g.board.place(6, 6, 1);
  g.lastTurnStones[1] = [{ x: 6, y: 6 }];
  give(g, 'secretAdmirer');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.board.get(6, 6), 0);
}

// 骑士：对方出贪牌被无效
{
  const g = freshGame();
  give(g, 'knight');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.knightDebuff[1], 1);
  toPlacing(g);
  g.place(0, 0);
  g.hands[1].push(makeCard('werewolf'));
  const tan = g.hands[1][g.hands[1].length - 1].uid;
  assert.equal(g.playCard(tan).ok, true);
  assert.equal(g.extraPlacement, 0, '被骑士无效，没有额外落子');
}

// 乌鸦：出牌前要自己选一张弃掉
{
  const g = freshGame();
  give(g, 'crow');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.crowTax[1], 2);
  toPlacing(g);
  g.place(0, 0);
  const handBefore = g.hands[1].length;
  give(g, 'werewolf');
  const tan = g.hands[1][g.hands[1].length - 1].uid;
  assert.equal(g.playCard(tan).ok, true);
  assert.equal(g.pending?.effect, 'crow-discard', '先要求弃牌');
  const sacrifice = g.hands[1].find((c) => c.uid !== tan)!.uid;
  assert.equal(g.choose([sacrifice]).ok, true);
  assert.equal(g.hands[1].length, handBefore - 1, '弃一张 + 打出一张');
  assert.equal(g.crowTax[1], 1);
  assert.equal(g.extraPlacement, 1, '狼人生效');
}

// 摄梦人不能直接反制义牌，只能反制术牌
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.hands[1] = [makeCard('dreamweaver')];
  give(g, 'witch');
  const witch = g.hands[0][g.hands[0].length - 1].uid;
  g.playCard(witch);
  assert.equal(g.window, null, '没有合法响应，窗口直接结算');
  assert.equal(g.pending?.effect, 'witch', '女巫正常生效');
  assert.equal(g.hands[1].some((c) => c.defId === 'dreamweaver'), true, '摄梦人没被打出');
}

// 守墓人 / 石像鬼：随机使用不崩溃
{
  const g = freshGame();
  g.discard.push(makeCard('werewolf'), makeCard('seer'));
  give(g, 'gravedigger');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
}

// 选目标时参数非法会被拒绝
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  give(g, 'witch');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  g.playCard(uid);
  assert.equal(g.choose([1, 2, 3]).ok, false, '最多选 2 颗');
}

// 手牌超过上限：由玩家自己选择弃哪些牌
{
  const g = freshGame();
  g.hands[0] = Array.from({ length: 8 }, () => makeCard('werewolf'));
  toPlacing(g);
  g.place(0, 0);
  assert.ok(g.pending, '超上限应弹出弃牌选择');
  assert.equal(g.pending?.effect, 'trim-hand');
  const excess = g.pending!.max;
  assert.equal(g.hands[0].length - excess, HAND_LIMIT);
  const sel = g.hands[0].slice(0, excess).map((c) => c.uid);
  assert.equal(g.choose(sel).ok, true);
  assert.equal(g.hands[0].length, HAND_LIMIT, '弃到 7 张');
  assert.equal(g.pending, null);
  assert.ok(
    g.log.some((e) => e.text.includes('弃掉') && e.text.includes('狼人')),
    '记录里写明弃了哪张牌',
  );
  assert.equal(g.current, 1, '弃完牌才换手');
}

// 狼巫：当前回合立即生效，之后两个回合继续 +1
{
  const g = freshGame();
  give(g, 'wolfWitch');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  g.endPlay();
  assert.equal(g.stonesLeft, 2, '本回合 1 + 1');
  g.place(0, 0);
  g.place(1, 0);
  assert.equal(g.current, 1);
  toPlacing(g);
  g.place(5, 5);
  assert.equal(g.current, 0);
  toPlacing(g);
  assert.equal(g.stonesLeft, 2, '下一回合仍然 +1');
}

// 一整局随机模拟：不崩溃、必然结束
{
  const g = new Game(2024);
  g.start();
  let guard = 0;
  while (g.phase !== 'over' && guard < 8000) {
    guard++;
    if (g.window) {
      g.respond(null);
      continue;
    }
    if (g.pending) {
      const pd = g.pending;
      if (pd.effect === 'trim-hand') {
        g.choose(g.hands[pd.player].slice(0, pd.max).map((c) => c.uid));
      } else {
        g.choose(pd.kind === 'cell' ? [0] : []);
      }
      continue;
    }
    if (g.phase === 'play') {
      toPlacing(g);
      continue;
    }
    if (g.phase !== 'placing') break;
    const empties = g.emptyCells();
    if (!empties.length) break;
    const pick = empties[Math.floor(Math.random() * empties.length)];
    assert.equal(g.place(pick.x, pick.y), true);
    const clearTrim = (): void => {
      let pd = g.pending;
      while (pd && pd.effect === 'trim-hand') {
        g.choose(g.hands[pd.player].slice(0, pd.max).map((c) => c.uid));
        pd = g.pending;
      }
    };
    clearTrim();
    assert.ok(g.hands[0].length <= 12, '回合中手牌可能临时超上限');
    assert.ok(g.hands[1].length <= 12);
  }
  assert.equal(g.phase, 'over');
  assert.ok(g.winner === 0 || g.winner === 1 || g.winner === 'draw');
}

// 基础落子与棋盘尺寸仍然正常
{
  const g = freshGame();
  assert.equal(g.board.size, SIZE);
  toPlacing(g);
  assert.equal(g.stonesLeft, 1);
}

// 术牌窗口：白痴无效女巫
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.hands[1] = [makeCard('idiot')];
  give(g, 'witch');
  const witch = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(witch).ok, true);
  assert.equal(g.window?.kind, 'card');
  assert.equal(g.window?.priority, 1);
  const idiot = g.hands[1][0].uid;
  assert.equal(g.respond(idiot).ok, true);
  assert.equal(g.window, null, '双方都没有可继续响应的牌，窗口立即结算');
  assert.equal(g.pending, null, '女巫被无效，不该进入选目标');
  assert.equal(g.board.get(3, 3), 1, '棋子还在');
}

// 术牌窗口：摄梦人反制白痴并夺走它
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.hands[0] = [makeCard('witch'), makeCard('dreamweaver')];
  g.hands[1] = [makeCard('idiot')];
  const witch = g.hands[0][0].uid;
  g.playCard(witch);
  const idiot = g.hands[1][0].uid;
  g.respond(idiot);
  const dream = g.hands[0][0].uid;
  g.respond(dream);
  assert.equal(g.window, null, '没有更多响应，窗口结算');
  assert.ok(g.hands[0].some((c) => c.defId === 'idiot'), '夺来的白痴进入手牌');
  assert.ok(g.pending, '女巫生效，进入选目标');
}

// 守卫在女巫选完目标之后才介入
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.hands[1] = [makeCard('guard')];
  give(g, 'witch');
  const witch = g.hands[0][g.hands[0].length - 1].uid;
  g.playCard(witch);
  assert.equal(g.pending?.effect, 'witch', '女巫先选目标');

  g.choose([3 * 16 + 3]);
  assert.equal(g.pending?.kind, 'guard', '选完目标后询问守卫');
  assert.equal(g.pending?.player, 1, '由被消除的一方决定');
  assert.equal(g.board.get(3, 3), 1, '还没消子');

  const guardUid = g.hands[1][0].uid;
  assert.equal(g.choose([guardUid]).ok, true, '用守卫保护');
  assert.equal(g.board.get(3, 3), 1, '棋子被保住');
  assert.equal(g.pending, null);
}

// 判定窗口：猎人点选 5 颗拆线，对局继续
{
  const g = freshGame();
  for (let x = 0; x < 9; x++) g.board.place(x, 0, 0);
  g.hands[1] = [makeCard('hunter')];
  toPlacing(g);
  assert.equal(g.place(9, 0), true);
  assert.equal(g.window?.kind, 'judge', '十字连线应开启判定窗口');
  g.respond(g.hands[1][0].uid);
  assert.equal(g.pending?.kind, 'enemyStones', '猎人需要点选目标');
  assert.equal(g.choose([0, 1, 2, 3, 4]).ok, true);
  assert.equal(g.winner, null, '线被拆掉，没有获胜');
  assert.equal(g.board.hasWinLine(0), false);
  assert.equal(g.phase, 'play', '对局继续');
}

// 判定窗口：炸弹人点选 5×5 中心
{
  const g = freshGame();
  for (let x = 0; x < 9; x++) g.board.place(x, 0, 0);
  g.hands[1] = [makeCard('bomber')];
  toPlacing(g);
  g.place(9, 0);
  assert.equal(g.window?.kind, 'judge');
  g.respond(g.hands[1][0].uid);
  assert.equal(g.pending?.kind, 'cell', '炸弹人需要选区域中心');
  assert.equal(g.choose([4]).ok, true, '选 (4,0) 作为中心');
  assert.equal(g.board.hasWinLine(0), false);
  assert.equal(g.phase, 'play');
}

// 判定窗口：没人能响应时，咒狐反杀
{
  const g = freshGame();
  for (let x = 0; x < 9; x++) g.board.place(x, 0, 0);
  g.hands[1] = [makeCard('foxSpirit')];
  toPlacing(g);
  g.place(9, 0);
  assert.equal(g.winner, 1, '败方持咒狐，改判败方胜');
  assert.equal(g.phase, 'over');
}

// 预言家展示老流氓与咒狐：老流氓保留并摸 2，咒狐进弃牌堆
{
  const g = freshGame();
  g.hands[1] = [makeCard('oldRogue'), makeCard('foxSpirit'), makeCard('seer')];
  give(g, 'seer');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.hands[1].some((c) => c.defId === 'oldRogue'), true, '老流氓保留');
  assert.equal(g.hands[1].some((c) => c.defId === 'foxSpirit'), false, '咒狐被弃');
  assert.ok(g.discard.some((c) => c.defId === 'foxSpirit'));
}

// 恶灵骑士反弹后，选目标的人变成对手，当前回合玩家不变
{
  const g = freshGame();
  g.board.place(3, 3, 0);
  g.board.place(4, 4, 0);
  g.hands[0] = [makeCard('witch')];
  g.hands[1] = [makeCard('undeadKnight')];
  const witch = g.hands[0][0].uid;
  assert.equal(g.playCard(witch).ok, true);
  assert.equal(g.window?.priority, 1);
  assert.equal(g.respond(g.hands[1][0].uid).ok, true);
  assert.equal(g.window, null, '窗口结算');
  assert.equal(g.current, 0, '回合还是施放者的');
  assert.equal(g.pending?.player, 1, '但选目标的是反弹后的承受方');
  assert.equal(g.choose([3 * 16 + 3]).ok, true);
  assert.equal(g.board.get(3, 3), null, '反弹后消掉施放者自己的子');
}

// 盗贼/奇迹商人盲选：pending 标记 hidden
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf'), makeCard('wolfKing')];
  give(g, 'thief');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(uid).ok, true);
  assert.equal(g.pending?.hidden, true, '盗贼看不到牌面');
}

// 出牌方不会被要求响应自己刚打出的牌
{
  const g = freshGame();
  g.board.place(3, 3, 1);
  g.hands[0] = [makeCard('witch'), makeCard('idiot')];
  g.hands[1] = [];
  const witch = g.hands[0][0].uid;
  assert.equal(g.playCard(witch).ok, true);
  assert.equal(g.window, null, '对方没术牌，直接把窗口结算掉，不能反过来问出牌方');
  assert.equal(g.pending?.effect, 'witch', '女巫正常进入选目标');
}

// 蚀时狼妃的两张额度是硬上限：预言家、野孩子这种免费牌也要占额度
{
  const g = freshGame();
  g.hands[1] = [makeCard('knight')];
  g.hands[0] = [makeCard('timeWolf'), makeCard('seer'), makeCard('wildChild'), makeCard('werewolf')];
  const [wolf, seer, wild, werewolf] = g.hands[0].map((c) => c.uid);
  assert.equal(g.playCard(wolf).ok, true);
  assert.equal(g.extraCards, 2);
  assert.equal(g.playCard(seer).ok, true, '预言家免费但占额度');
  assert.equal(g.extraCards, 1);
  assert.equal(g.playCard(wild).ok, true);
  assert.equal(g.extraCards, 0);
  assert.equal(g.pending?.hidden, true, '野孩子盲选');
  g.choose([g.hands[1][0].uid]);
  assert.equal(g.canPlay(werewolf), false, '额度用完就不能再出牌');
}

// 野孩子、狼美人都是盲选
{
  const g = freshGame();
  g.hands[1] = [makeCard('werewolf')];
  give(g, 'wolfBeauty');
  const uid = g.hands[0][g.hands[0].length - 1].uid;
  g.playCard(uid);
  assert.equal(g.pending?.hidden, true);
}

// 乌鸦的弃牌税也管术牌：响应前同样要先弃一张
{
  const g = freshGame();
  give(g, 'crow');
  const crow = g.hands[0][g.hands[0].length - 1].uid;
  assert.equal(g.playCard(crow).ok, true);
  toPlacing(g);
  g.place(0, 0);

  // 白方摸牌后落子，把回合交回黑方
  toPlacing(g);
  g.place(1, 1);
  assert.equal(g.current, 0);

  give(g, 'witch');
  const witch = g.hands[0][g.hands[0].length - 1].uid;
  g.hands[1] = [makeCard('idiot'), makeCard('werewolf')];
  assert.equal(g.playCard(witch).ok, true);
  assert.equal(g.window?.priority, 1, '白方获得响应权');

  const idiot = g.hands[1][0].uid;
  assert.equal(g.respond(idiot).ok, true);
  assert.equal(g.pending?.effect, 'crow-respond', '响应前要先弃牌');
  assert.equal(g.choose([g.hands[1][1].uid]).ok, true);
  assert.equal(g.crowTax[1], 1, '弃一张后税减一');
  assert.equal(g.hands[1].length, 0, '弃掉狼人，白痴作为响应打出');
  assert.equal(g.window, null, '响应结算完毕');
}

// 对局记录最多保留 20 轮
{
  const g = freshGame();
  g.log = Array.from({ length: 60 }, (_, i) => ({ text: `r${i + 1}`, round: i + 1 }));
  g.round = 60;
  const snap = buildSnapshot(g, 0, 'TEST', true);
  assert.equal(snap.log.length, 20, '只保留最近 20 轮');
  assert.equal(snap.log[0].text, 'r41');
  assert.equal(snap.log[19].text, 'r60');
}

// 恶灵骑士只能反弹“以对方为目标”的非术牌：对自己用的狼王不能被反弹
{
  const g = freshGame();
  g.hands[0] = [makeCard('wolfKing')];
  g.hands[1] = [makeCard('undeadKnight')];
  const wk = g.hands[0][0].uid;
  assert.equal(g.playCard(wk).ok, true);
  assert.equal(g.window, null, '狼王是对自己用的，不触发反弹');
  g.endPlay();
  assert.equal(g.stonesLeft, 5, '狼王正常生效');
  assert.equal(g.hands[1].some((c) => c.defId === 'undeadKnight'), true, '恶灵骑士没用掉');
}

// 纯白之女：转化对方本回合全部落子；转化后连成十连会开启新一轮判定
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[1] = [makeCard('whiteLady')];
  g.hands[0] = [makeCard('whiteLady')];
  for (let x = 0; x < 10; x++) assert.equal(g.place(x, 0), true);
  assert.ok(g.window, '达成十连后开判定窗口');
  // 窗口刚开时，达成方 0 手里也有纯白之女，但不允许使用
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'whiteLady'),
    false,
    '同一窗口内，达成方不能反用纯白之女',
  );

  const wl = g.hands[1][0].uid;
  assert.equal(g.respond(wl).ok, true);
  for (let x = 0; x < 10; x++) assert.equal(g.board.get(x, 0), 1, '本回合的 10 颗子全部易主');

  // 转化后 1 连成十连 → 开启新一轮判定，此时 0 成为「未达成方」
  assert.ok(g.window, '转化后应开启新的判定窗口');
  assert.equal(g.window?.caster, 1, '新一轮由转化方作为达成方');
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'whiteLady'),
    true,
    '新一轮判定里对方可以用纯白之女反制',
  );
  const backWl = g.hands[0].find((c) => c.defId === 'whiteLady')!.uid;
  assert.equal(g.respond(backWl).ok, true, '反制成功');
  assert.equal(g.winner, 0, '棋子被转回去，原达成方获胜');
  for (let x = 0; x < 10; x++) assert.equal(g.board.get(x, 0), 0, '棋子又回到 0 名下');
}

// 旧连线不会每回合重复触发判定窗口
{
  const g = freshGame();
  for (let x = 0; x < 10; x++) g.board.place(x, 0, 0);
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 1;
  g.place(0, 5);
  assert.equal(g.window, null, '本回合没连成十连，不触发判定');
}

// 纯白之女被白痴 / 摄梦人打断时不转化
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[1] = [makeCard('whiteLady')];
  g.hands[0] = [makeCard('idiot')];
  for (let x = 0; x < 10; x++) g.place(x, 0);
  assert.equal(g.respond(g.hands[1][0].uid).ok, true, '白方用纯白之女');
  assert.equal(g.respond(g.hands[0][0].uid).ok, true, '黑方用白痴');
  for (let x = 0; x < 10; x++) assert.equal(g.board.get(x, 0), 0, '被白痴无效，棋子不转化');
  assert.equal(g.winner, 0, '原达成方获胜');
}
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[1] = [makeCard('whiteLady')];
  g.hands[0] = [makeCard('dreamweaver')];
  for (let x = 0; x < 10; x++) g.place(x, 0);
  const wl = g.hands[1][0].uid;
  assert.equal(g.respond(wl).ok, true, '白方用纯白之女');
  assert.equal(g.respond(g.hands[0][0].uid).ok, true, '黑方用摄梦人');
  for (let x = 0; x < 10; x++) assert.equal(g.board.get(x, 0), 0, '被摄梦人无效，棋子不转化');
  assert.equal(g.hands[0].some((c) => c.defId === 'whiteLady'), true, '摄梦人夺走纯白之女');
  assert.equal(g.winner, 0, '原达成方获胜');
}

// 盗贼：偷来的牌带「盗」标记，非使用离手时对方盲选偷回一张
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 3;
  g.hands[0] = [makeCard('thief'), makeCard('werewolf')];
  g.hands[1] = [makeCard('seer'), makeCard('witch'), makeCard('knight')];

  assert.equal(g.playCard(g.hands[0][0].uid).ok, true, '打出盗贼');
  const picks = g.hands[1].slice(0, 2).map((c) => c.uid);
  assert.equal(g.choose(picks).ok, true, '盲选对方两张牌');
  const marked = g.hands[0].filter((c) => c.thiefMark);
  assert.equal(marked.length, 2, '偷来的两张牌都带标记');

  // 乌鸦诅咒弃牌：被弃的标记牌属于“不因使用离手”
  g.phase = 'play';
  g.actionsLeft = 1;
  g.playBudget = 1;
  g.playedAny = false;
  g.crowTax[0] = 1;
  const playable = g.hands[0].find((c) => c.defId === 'werewolf')!;
  assert.equal(g.playCard(playable.uid).ok, true, '触发乌鸦弃牌');
  assert.equal(g.pending?.effect, 'crow-discard', '先弃一张');
  assert.equal(g.choose([marked[0].uid]).ok, true, '弃掉一张标记牌');

  // 可能会先开响应窗口，关闭它
  if (g.window) g.respond(null);
  if (g.window) g.respond(null);
  assert.equal(g.pending?.effect, 'thief-steal', '对方获得一次盲选偷牌');
  assert.equal(g.pending?.player, 1, '由被偷的一方执行偷取');
}

// 盗贼连锁：对方偷走标记牌时，会再触发一次偷牌
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 3;
  g.hands[0] = [makeCard('thief'), makeCard('werewolf')];
  g.hands[1] = [makeCard('seer'), makeCard('witch'), makeCard('thief'), makeCard('knight')];

  assert.equal(g.playCard(g.hands[0][0].uid).ok, true, '黑方盗贼');
  assert.equal(g.choose(g.hands[1].slice(0, 2).map((c) => c.uid)).ok, true);
  const marked = g.hands[0].filter((c) => c.thiefMark);
  assert.equal(marked.length, 2);

  // 轮到白方用盗贼，把黑方一张标记牌偷走
  g.current = 1;
  g.phase = 'play';
  g.playBudget = 2;
  g.playedAny = false;
  g.turnOnlyTan = false;
  g.forcedCard[1] = null;
  const thief2 = g.hands[1].find((c) => c.defId === 'thief')!;
  assert.equal(g.playCard(thief2.uid).ok, true, '白方盗贼');
  const picks = [marked[0].uid, g.hands[0].find((c) => c.defId === 'werewolf')!.uid];
  assert.equal(g.choose(picks).ok, true, '偷走一张标记牌');
  assert.equal(g.pending?.effect, 'thief-steal', '触发连锁偷牌');
  assert.equal(g.pending?.player, 1);
}

// 骑士被恶灵骑士反弹：效果算“下回合”，不会在当回合结算
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 2;
  g.hands[0] = [makeCard('knight'), makeCard('werewolf')];
  g.hands[1] = [makeCard('undeadKnight'), makeCard('seer'), makeCard('witch')];

  assert.equal(g.playCard(g.hands[0][0].uid).ok, true, '黑方用骑士');
  const unr = g.hands[1].find((c) => c.defId === 'undeadKnight')!.uid;
  assert.equal(g.respond(unr).ok, true, '白方恶灵骑士反弹');
  assert.equal(g.knightDebuff[0], 1, '骑士效果落到黑方头上');

  const before = g.hands[1].length;
  g.endPlay();
  assert.equal(g.place(7, 7), true);
  assert.equal(g.knightDebuff[0], 1, '反弹效果保留到下一回合');
  assert.equal(g.hands[1].length, before, '当回合不摸牌');

  // 白方回合
  assert.equal(g.drawAction().ok, true);
  assert.equal(g.place(9, 9), true);

  // 黑方下回合：没出贪牌，白方摸 2
  assert.equal(g.drawAction().ok, true);
  const before2 = g.hands[1].length;
  assert.equal(g.place(0, 0), true);
  assert.equal(g.hands[1].length, before2 + 2, '下一回合才触发摸牌');
}

// 开局手牌里「平民 / 老流氓」最多一张
{
  for (let seed = 1; seed <= 30; seed++) {
    const g = new Game(seed);
    g.start();
    for (const p of [0, 1] as const) {
      const n = g.hands[p].filter((c) => c.defId === 'commoner' || c.defId === 'oldRogue').length;
      assert.ok(n <= 1, `seed ${seed} 玩家${p} 开局平民类 ${n} 张`);
    }
  }
}

// 老流氓：和平民同时存在时一起弃掉摸 3
{
  const g = new Game(7);
  g.start();
  g.deck = g.deck.filter((c) => c.defId !== 'commoner' && c.defId !== 'oldRogue');
  g.hands[0] = [makeCard('commoner'), makeCard('oldRogue'), makeCard('werewolf')];
  (g as unknown as { checkCommoner(p: number): void }).checkCommoner(0);
  assert.equal(g.hands[0].some((c) => c.defId === 'oldRogue'), false, '老流氓被弃掉');
  assert.equal(g.hands[0].some((c) => c.defId === 'commoner'), false, '平民被弃掉');
  assert.ok(g.log.some((e) => e.text.includes('平民 + 老流氓')), '记录里写明组合');
}

// 老流氓被展示：保留此牌并摸 2
{
  const g = new Game(9);
  g.start();
  g.deck = g.deck.filter((c) => c.defId !== 'commoner' && c.defId !== 'oldRogue');
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 3;
  g.hands[0] = [makeCard('wildChild')];
  const rogue = makeCard('oldRogue');
  g.hands[1] = [rogue, makeCard('seer')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  assert.equal(g.choose([rogue.uid]).ok, true);
  assert.ok(g.hands[1].some((c) => c.uid === rogue.uid), '老流氓留在手里');
  assert.ok(g.log.some((e) => e.text.includes('老流氓被展示')), '有展示记录');
}

// 判定窗口里，达成方不能用猎人 / 炸弹人拆自己的线
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[0] = [makeCard('hunter'), makeCard('bomber'), makeCard('idiot')];
  g.hands[1] = [makeCard('hunter')];
  for (let x = 0; x < 10; x++) assert.equal(g.place(x, 0), true);

  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'hunter' || c.defId === 'bomber'),
    false,
    '达成方不能用拆线牌',
  );
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'idiot'),
    true,
    '白痴仍然可以用',
  );

  // 防守方用猎人
  assert.equal(g.respond(g.hands[1][0].uid).ok, true, '防守方用猎人');
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'hunter'),
    false,
    '达成方仍然不能用猎人',
  );
  g.respond(null);
  if (g.pending) g.choose([]);
  assert.equal(g.winner, 0, '连线没被拆，达成方获胜');
  assert.equal(g.hands[0].some((c) => c.defId === 'hunter'), true, '猎人在达成方手里没被用掉');
}

// 已知牌：预言家展示过的、被别人从你手里偷走的，都应该一直记着
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 2;
  g.hands[0] = [makeCard('seer')];
  g.hands[1] = [makeCard('witch'), makeCard('knight'), makeCard('crow')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  assert.equal(g.knownCards(0).length, 3, '预言家看到的三张牌都算已知');
  assert.equal(buildSnapshot(g, 0, 'TEST', true).known.length, 3);
  assert.equal(buildSnapshot(g, 1, 'TEST', true).known.length, 0, '对方看不到我的已知信息');
}

// 被偷走的牌，原主人一直知道它在对方手里
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 3;
  g.hands[0] = [makeCard('thief')];
  g.hands[1] = [makeCard('seer'), makeCard('witch'), makeCard('knight')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  const picks = g.hands[1].slice(0, 2).map((c) => c.uid);
  assert.equal(g.choose(picks).ok, true);
  assert.equal(g.knownCards(1).length, 2, '被偷的两张仍然已知');
  assert.equal(buildSnapshot(g, 1, 'TEST', true).known.length, 2);
}

// 普通牌结算完自动进入落子，不需要再点一次
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('werewolf')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'placing', '结算完直接进入落子');
}

// 免费的牌不占动作：预言家之后还能再出一张
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('seer'), makeCard('werewolf')];
  g.hands[1] = [makeCard('witch')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'play', '免费牌不结束出牌阶段');
  assert.equal(g.actionsLeft, 1);
  const second = g.hands[0].find((c) => c.defId === 'werewolf')!;
  assert.equal(g.playCard(second.uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'placing');
}

// 蚀时狼妃：不立刻落子，用完两张额外牌才自动落子
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('timeWolf'), makeCard('werewolf'), makeCard('werewolf')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'play', '狼妃还有额外牌，不自动落子');
  assert.equal(g.extraCards, 2);

  const extra1 = g.hands[0].find((c) => c.defId === 'werewolf')!;
  assert.equal(g.playCard(extra1.uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'play', '用掉一张后还能继续');
  assert.equal(g.extraCards, 1);

  const extra2 = g.hands[0].find((c) => c.defId === 'werewolf')!;
  assert.equal(g.playCard(extra2.uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.phase, 'placing', '两张额外牌用完自动落子');
}

// 需要选目标的牌：选完之后同样自动进入落子
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.board.place(5, 5, 1);
  g.hands[0] = [makeCard('witch')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.pending?.effect, 'witch', '进入选棋子');
  assert.equal(g.choose([]).ok, true);
  assert.equal(g.phase, 'placing', '选完自动落子');
}

// 奇迹商人的两步选择做完后才自动落子
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('miracleMerchant')];
  g.hands[1] = [makeCard('seer'), makeCard('witch')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  for (let i = 0; i < 6 && g.window; i++) g.respond(null);
  assert.equal(g.pending?.effect, 'miracleMerchant-gain');
  assert.equal(g.choose([g.hands[1][0].uid]).ok, true);
  assert.equal(g.phase, 'play', '还要还牌，不能落子');
  assert.equal(g.pending?.effect, 'miracleMerchant-give');
  const giveBack = g.hands[0][0].uid;
  assert.equal(g.choose([giveBack]).ok, true);
  assert.equal(g.phase, 'placing', '两步做完自动落子');
}

// 守卫：判定窗口里不能提前用，等猎人选完目标再问
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[0] = [makeCard('guard')];
  g.hands[1] = [makeCard('hunter')];
  for (let x = 0; x < 10; x++) assert.equal(g.place(x, 0), true);

  assert.equal(g.window?.caster, 0);
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'guard'),
    false,
    '判定窗口刚开时守卫不出现',
  );

  assert.equal(g.respond(g.hands[1][0].uid).ok, true, '防守方用猎人');
  assert.equal(
    g.reactionCards(0).some((c) => c.defId === 'guard'),
    false,
    '猎人还没选目标，守卫仍然不出现',
  );

  const hunterPending = g.pending!;
  assert.equal(hunterPending.effect, 'judge-hunter');
  const picks = g.optionCoords(hunterPending.kind, hunterPending.player).slice(0, 5).map((c) => c.y * 16 + c.x);
  assert.equal(g.choose(picks).ok, true, '猎人选完目标');

  assert.equal(g.pending?.kind, 'guard', '现在才询问守卫');
  assert.equal(g.pending?.player, 0);
  const guardUid = g.hands[0].find((c) => c.defId === 'guard')!.uid;
  assert.equal(g.choose([guardUid]).ok, true, '打出守卫');
  assert.equal(g.board.get(0, 0), 0, '守卫保住了己方棋子');
  assert.equal(g.winner, 0, '连线仍在，达成方获胜');
}

// 平民触发会带上特效信号，并给出牌堆/弃牌堆数量
{
  const g = new Game(7);
  g.start();
  g.deck = g.deck.filter((c) => c.defId !== 'commoner' && c.defId !== 'oldRogue');
  g.hands[0] = [makeCard('commoner'), makeCard('commoner')];
  (g as unknown as { checkCommoner(p: number): void }).checkCommoner(0);
  const s = buildSnapshot(g, 0, 'TEST', true);
  assert.ok(s.pulse, '有平民特效信号');
  assert.equal(s.pulse?.player, 0);
  assert.ok(s.discardCount >= 2, '两张平民进了弃牌堆');
  assert.ok(s.deckCount >= 0);
}

// 炸弹人：选完区域中心后再询问守卫
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'placing';
  g.stonesLeft = 10;
  g.hands[0] = [makeCard('guard')];
  g.hands[1] = [makeCard('bomber')];
  for (let x = 0; x < 10; x++) assert.equal(g.place(x, 0), true);

  assert.equal(g.respond(g.hands[1][0].uid).ok, true, '防守方用炸弹人');
  assert.equal(g.pending?.effect, 'judge-bomber', '先选区域');
  assert.equal(g.choose([2 * 16 + 4]).ok, true, '选中心 (4,2)');

  assert.equal(g.pending?.kind, 'guard', '区域确定后询问守卫');
  assert.equal(g.pending?.player, 0);
  assert.equal(g.choose([g.hands[0][0].uid]).ok, true, '用守卫保护');
  for (let x = 2; x <= 6; x++) assert.equal(g.board.get(x, 0), 0, '范围内的己方棋子被保住');
  assert.equal(g.winner, 0);
}

// 白狼王：对方选完要消除的棋子后，才询问守卫
{
  const g = freshGame();
  g.current = 1;
  g.phase = 'play';
  g.playBudget = 2;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.board.place(5, 5, 0);
  g.board.place(6, 5, 0);
  g.hands[1] = [makeCard('whiteWolfKing')];
  g.hands[0] = [makeCard('guard')];

  assert.equal(g.playCard(g.hands[1][0].uid).ok, true, '白方用白狼王');
  assert.equal(g.pending?.effect, 'whiteWolfKing-own', '先选自己的子');
  assert.equal(g.choose([]).ok, true, '自己不消子');

  assert.equal(g.pending?.effect, 'whiteWolfKing-enemy', '再选对方的子');
  assert.equal(g.choose([5 * 16 + 5, 6 * 16 + 5]).ok, true, '选完目标');

  assert.equal(g.pending?.kind, 'guard', '目标确定后才问守卫');
  assert.equal(g.pending?.player, 0);
  assert.equal(g.choose([g.hands[0][0].uid]).ok, true, '用守卫保护');
  assert.equal(g.board.get(5, 5), 0, '棋子被保住');
  assert.equal(g.board.get(6, 5), 0);
}

// 连锁响应后，窗口提示要指向最新打出的牌，而不是最初那张
{
  const g = freshGame();
  g.current = 0;
  g.phase = 'play';
  g.playBudget = 1;
  g.actionsLeft = 1;
  g.playedAny = false;
  g.hands[0] = [makeCard('whiteWolfKing'), makeCard('idiot')];
  g.hands[1] = [makeCard('idiot')];
  assert.equal(g.playCard(g.hands[0][0].uid).ok, true);
  assert.ok((g.window?.prompt ?? '').includes('白狼王'), '初始提示是白狼王');

  assert.equal(g.respond(g.hands[1][0].uid).ok, true, '对方用白痴响应');
  assert.ok(g.window, '窗口还在，可以继续连锁');
  assert.ok((g.window?.prompt ?? '').includes('白方'), '提示已切换到白方');
  assert.ok((g.window?.prompt ?? '').includes('白痴'), '提示已切换到白痴');
  assert.ok(!(g.window?.prompt ?? '').includes('白狼王'), '不再指向最初的白狼王');
}

console.log('game.test.ts 全部通过');

