import assert from 'node:assert/strict';
import { Board, LineScorer, SIZE } from '../src/board.ts';

// 基础落子 / 占用
{
  const b = new Board();
  assert.equal(b.place(3, 4, 0), true);
  assert.equal(b.place(3, 4, 1), false, '同一格不能重复落子');
  assert.equal(b.get(3, 4), 0);
  assert.equal(b.countStones(0), 1);
  assert.equal(b.remove(3, 4), true);
  assert.equal(b.get(3, 4), null);
}

// 横向五连：一条线只算一段
{
  const b = new Board();
  for (let x = 2; x <= 6; x++) b.place(x, 7, 0);
  const runs = b.runsOf(0, 5);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].cells.length, 5);
  assert.equal(runs[0].axis, 0);
}

// 斜向与竖向
{
  const b = new Board();
  for (let i = 0; i < 6; i++) b.place(i, i, 1);
  assert.equal(b.runsOf(1, 5).length, 1);
  assert.equal(b.hasWinLine(1), false);

  for (let y = 0; y < 10; y++) b.place(14, y, 0);
  assert.equal(b.hasWinLine(0), true, '竖线 10 子应触发十字连线');
}

// 隔断不算连
{
  const b = new Board();
  for (const x of [0, 1, 2, 4, 5, 6]) b.place(x, 0, 0);
  assert.equal(b.runsOf(0, 3).length, 2, '被空点隔开的两段应分开计');
}

// 五连奖励：3 连变 7 连只算 1 次
{
  const b = new Board();
  const s = new LineScorer();
  assert.equal(s.settle(b, 0), 0);
  for (let x = 0; x < 3; x++) b.place(x, 0, 0);
  assert.equal(s.settle(b, 0), 0, '3 连不给奖励');
  for (let x = 3; x < 7; x++) b.place(x, 0, 0);
  assert.equal(s.settle(b, 0), 1, '3→7 只算 1 次');
  b.place(7, 0, 0);
  assert.equal(s.settle(b, 0), 0, '延长到 8 不再给奖励');
}

// 不同方向各自计数
{
  const b = new Board();
  const s = new LineScorer();
  for (let i = 0; i < 5; i++) {
    b.place(i, 7, 0); // 横
    b.place(7, i, 0); // 竖（与横共用中心）
  }
  assert.equal(s.settle(b, 0), 2, '横竖各一条应摸 2 张');
}

// 十字连线本身不计五连奖励
{
  const b = new Board();
  const s = new LineScorer();
  for (let x = 0; x < 10; x++) b.place(x, 3, 0);
  assert.equal(b.hasWinLine(0), true);
  assert.equal(s.settle(b, 0), 0, '10 连线不计入五连奖励');
}

// 满盘
{
  const b = new Board();
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) b.place(x, y, (x + y) % 2 === 0 ? 0 : 1);
  assert.equal(b.isFull(), true);
  assert.equal(b.emptyCells().length, 0);
}

console.log('board.test.ts 全部通过');
