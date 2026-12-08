/** 对局状态机 v0.1：发牌、回合、落子、五连摸牌、加速、胜负。出牌与响应窗口在下一版接入。 */

import { Board, LineScorer, other, PLAYER_NAMES, type Coord, type Player } from './board.ts';
import { CARDS, makeCard, cardName, type CardInstance } from './cards.ts';

export type Phase = 'turnStart' | 'placing' | 'over';

export interface LogEntry {
  text: string;
  player?: Player;
  kind?: 'info' | 'card' | 'win';
}

export const HAND_LIMIT = 7;

/** 第 11/21/31/41 轮起，基础落子值 +1/+2/+3/+4。 */
export function accelerationForRound(round: number): number {
  let bonus = 0;
  for (const pivot of [11, 21, 31, 41]) if (round >= pivot) bonus++;
  return bonus;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Game {
  board = new Board();
  readonly scorer = new LineScorer();
  hands: [CardInstance[], CardInstance[]] = [[], []];
  deck: CardInstance[] = [];
  discard: CardInstance[] = [];
  current: Player = 0;
  round = 1;
  turnsPlayed = 0;
  stonesLeft = 0;
  phase: Phase = 'turnStart';
  winner: Player | 'draw' | null = null;
  /** 最近一次落子，用于界面标记。 */
  lastPlacement: Coord | null = null;
  log: LogEntry[] = [];
  /** 先手玩家（发牌 3 张的那位）。 */
  firstPlayer: Player = 0;

  private rng: () => number = Math.random;

  constructor(seed?: number) {
    this.rng = seed === undefined ? Math.random : mulberry32(seed);
  }

  // ---------- 初始化 ----------

  start(): void {
    this.board = new Board();
    this.scorer.reset();
    this.deck = CARDS.flatMap((def) => Array.from({ length: def.copies }, () => makeCard(def.id)));
    this.shuffle(this.deck);
    this.hands = [[], []];
    this.discard = [];
    this.log = [];
    this.winner = null;
    this.turnsPlayed = 0;
    this.round = 1;
    this.firstPlayer = this.rng() < 0.5 ? 0 : 1;
    this.current = this.firstPlayer;
    // 先手 3 张，后手 4 张
    this.draw(this.firstPlayer, 3);
    this.draw(other(this.firstPlayer), 4);
    this.log.push({ text: `${PLAYER_NAMES[this.firstPlayer]}先行，先手 3 张 / 后手 4 张`, kind: 'info' });
    this.beginTurn();
  }

  private shuffle<T>(arr: T[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  // ---------- 牌堆 ----------

  /** 抽 n 张；牌堆空了把弃牌堆洗回。抽不到则提前停下并返回实际张数。 */
  draw(player: Player, n: number): number {
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      if (this.deck.length === 0) {
        if (this.discard.length === 0) break;
        this.deck = this.discard;
        this.discard = [];
        this.shuffle(this.deck);
        this.log.push({ text: '牌堆抽空，弃牌堆洗回', kind: 'info' });
      }
      const card = this.deck.pop();
      if (!card) break;
      this.hands[player].push(card);
      drawn++;
    }
    return drawn;
  }

  discardCard(player: Player, uid: number): boolean {
    const i = this.hands[player].findIndex((c) => c.uid === uid);
    if (i < 0) return false;
    const [card] = this.hands[player].splice(i, 1);
    this.discard.push(card);
    return true;
  }

  // ---------- 回合 ----------

  basePlacement(): number {
    return 1 + accelerationForRound(this.round);
  }

  private beginTurn(): void {
    if (this.winner !== null) return;
    this.phase = 'placing';
    this.stonesLeft = this.basePlacement();
    this.log.push({ text: `第 ${this.round} 轮 · ${PLAYER_NAMES[this.current]}回合，需落 ${this.stonesLeft} 子`, player: this.current });
  }

  canPlace(x: number, y: number): boolean {
    return this.phase === 'placing' && this.stonesLeft > 0 && this.board.isEmpty(x, y);
  }

  /** 落一子。落满本回合额度后自动结算。 */
  place(x: number, y: number): boolean {
    if (!this.canPlace(x, y)) return false;
    this.board.place(x, y, this.current);
    this.lastPlacement = { x, y };
    this.stonesLeft--;
    this.log.push({ text: `落子 (${x + 1}, ${y + 1})`, player: this.current });
    if (this.stonesLeft === 0) this.settleTurn();
    return true;
  }

  /** 本回合结算：五连摸牌 → 手牌调整 → 胜负/平局 → 换手。 */
  private settleTurn(): void {
    const p = this.current;

    const winLine = this.board.hasWinLine(p);
    const bonus = this.scorer.settle(this.board, p);
    if (bonus > 0) {
      const got = this.draw(p, bonus);
      this.log.push({ text: `达成 ${bonus} 条五子连线，摸 ${got} 张`, player: p, kind: 'card' });
    }

    this.trimHand(p);

    if (winLine) {
      // TODO: 判定窗口（猎人/炸弹人/纯白之女/守卫/咒狐）
      this.winner = p;
      this.phase = 'over';
      this.log.push({ text: `${PLAYER_NAMES[p]}达成十字连线，获胜`, player: p, kind: 'win' });
      return;
    }

    if (this.board.isFull()) {
      this.winner = 'draw';
      this.phase = 'over';
      this.log.push({ text: '棋盘落满，平局', kind: 'win' });
      return;
    }

    this.turnsPlayed++;
    this.round = Math.floor(this.turnsPlayed / 2) + 1;
    this.current = other(p);
    this.beginTurn();
  }

  private trimHand(p: Player): void {
    while (this.hands[p].length > HAND_LIMIT) {
      const card = this.hands[p].pop();
      if (!card) break;
      this.discard.push(card);
      this.log.push({ text: `手牌超过 ${HAND_LIMIT}，弃置 ${cardName(card)}`, player: p, kind: 'card' });
    }
  }

  // ---------- 查询 ----------

  hand(player: Player): CardInstance[] {
    return this.hands[player];
  }

  placementPreview(): number {
    return this.phase === 'placing' ? this.stonesLeft : 0;
  }

  emptyCells(): Coord[] {
    return this.board.emptyCells();
  }
}
