/** 对局状态机：发牌、出牌阶段、落子、五连摸牌、加速、胜负。 */

import { Board, LineScorer, other, PLAYER_NAMES, type Coord, type Player } from './board.ts';
import { CARDS, CARD_BY_ID, makeCard, cardName, type CardInstance } from './cards.ts';

export type Phase = 'turnStart' | 'play' | 'placing' | 'over';

export interface LogEntry {
  text: string;
  player?: Player;
  kind?: 'info' | 'card' | 'win';
}

export interface PlayResult {
  ok: boolean;
  msg?: string;
}

export const HAND_LIMIT = 7;

/** 已经实现效果的牌；其余牌暂时不能出，避免点了没反应。 */
export const IMPLEMENTED = new Set<string>([
  'werewolf',
  'wolfKing',
  'wolfWitch',
  'cupid',
  'nightmare',
  'bloodMoon',
  'prince',
  'demonHunter',
  'timeWolf',
  'magician',
]);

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
  phase: Phase = 'turnStart';
  winner: Player | 'draw' | null = null;
  lastPlacement: Coord | null = null;
  log: LogEntry[] = [];
  firstPlayer: Player = 0;

  // 回合内状态
  playBudget = 0;
  playedAny = false;
  turnNoCard = false;
  turnOnlyTan = false;
  extraPlacement = 0;
  placeBonus = 0;
  stonesLeft = 0;

  // 跨回合状态的倒计时（按受影响方的回合开始递减）
  noCardTurns: [number, number] = [0, 0];
  onlyTanTurns: [number, number] = [0, 0];
  cupidTurns: [number, number] = [0, 0];
  wolfWitchTurns: [number, number] = [0, 0];
  extraTurns: [number, number] = [0, 0];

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
    this.noCardTurns = [0, 0];
    this.onlyTanTurns = [0, 0];
    this.cupidTurns = [0, 0];
    this.wolfWitchTurns = [0, 0];
    this.extraTurns = [0, 0];
    this.firstPlayer = this.rng() < 0.5 ? 0 : 1;
    this.current = this.firstPlayer;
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

  // ---------- 回合 ----------

  basePlacement(): number {
    return 1 + accelerationForRound(this.round);
  }

  private beginTurn(): void {
    if (this.winner !== null) return;
    const p = this.current;

    this.turnNoCard = this.noCardTurns[p] > 0;
    if (this.turnNoCard) this.noCardTurns[p]--;

    this.turnOnlyTan = this.onlyTanTurns[p] > 0;
    if (this.turnOnlyTan) this.onlyTanTurns[p]--;

    const cupid = this.cupidTurns[p] > 0;
    if (cupid) this.cupidTurns[p]--;

    this.placeBonus = 0;
    if (this.wolfWitchTurns[p] > 0) {
      this.placeBonus = 2;
      this.wolfWitchTurns[p]--;
    }

    this.playBudget = 1 + (cupid ? 1 : 0);
    this.playedAny = false;
    this.extraPlacement = 0;
    this.stonesLeft = 0;
    this.phase = 'play';

    const notes: string[] = [];
    if (this.turnNoCard) notes.push('禁用出牌');
    if (this.turnOnlyTan) notes.push('只能出贪牌且不能摸牌');
    if (cupid) notes.push('出牌数 +1');
    if (this.placeBonus) notes.push(`额外落 ${this.placeBonus} 子`);
    this.log.push({
      text: `第 ${this.round} 轮 · ${PLAYER_NAMES[p]}回合${notes.length ? `（${notes.join('、')}）` : ''}`,
      player: p,
    });
  }

  /** 当前玩家能不能摸牌（血月使徒禁止摸牌）。 */
  canDraw(): boolean {
    return this.phase === 'play' && !this.playedAny && !this.turnOnlyTan;
  }

  /** 还没出牌时可以放弃出牌直接进入落子。 */
  canEndPlay(): boolean {
    return this.phase === 'play';
  }

  /** 某张手牌现在能不能出。 */
  canPlay(uid: number): boolean {
    if (this.phase !== 'play' || this.playBudget <= 0 || this.turnNoCard) return false;
    const card = this.hands[this.current].find((c) => c.uid === uid);
    if (!card) return false;
    const def = CARD_BY_ID[card.defId];
    if (!def || def.timing !== 'prePlace') return false;
    if (this.turnOnlyTan && def.category !== 'tan') return false;
    return IMPLEMENTED.has(def.id);
  }

  /** 回合开始二选一里的「摸一张」。 */
  drawAction(): PlayResult {
    if (!this.canDraw()) return { ok: false, msg: this.turnOnlyTan ? '本回合不能摸牌' : '现在不能摸牌' };
    const got = this.draw(this.current, 1);
    if (got === 0) return { ok: false, msg: '牌堆是空的' };
    this.playBudget = 0;
    this.playedAny = true;
    this.enterPlacing();
    return { ok: true };
  }

  endPlay(): PlayResult {
    if (this.phase !== 'play') return { ok: false, msg: '现在不在出牌阶段' };
    this.enterPlacing();
    return { ok: true };
  }

  playCard(uid: number): PlayResult {
    if (this.phase !== 'play') return { ok: false, msg: '现在不在出牌阶段' };
    if (this.turnNoCard) return { ok: false, msg: '你本回合不能使用牌' };
    if (this.playBudget <= 0) return { ok: false, msg: '本回合出牌次数已用完' };
    const idx = this.hands[this.current].findIndex((c) => c.uid === uid);
    if (idx < 0) return { ok: false, msg: '手牌里没有这张' };
    const card = this.hands[this.current][idx];
    const def = CARD_BY_ID[card.defId];
    if (def.timing !== 'prePlace') return { ok: false, msg: '这张牌只能在响应时使用' };
    if (this.turnOnlyTan && def.category !== 'tan') return { ok: false, msg: '本回合只能使用贪牌' };
    if (!IMPLEMENTED.has(def.id)) return { ok: false, msg: '这张牌的效果还没实现' };

    this.hands[this.current].splice(idx, 1);
    this.log.push({ text: `打出 ${def.name}`, player: this.current, kind: 'card' });
    const effect = this.applyCard(def.id, this.current);
    this.discard.push(card);
    if (!effect.ok) return effect;

    this.playBudget--;
    this.playedAny = true;
    return { ok: true };
  }

  private applyCard(id: string, p: Player): PlayResult {
    const o = other(p);
    switch (id) {
      case 'werewolf':
        this.extraPlacement += 1;
        return { ok: true };
      case 'wolfKing':
        this.extraPlacement += 4;
        return { ok: true };
      case 'wolfWitch':
        this.wolfWitchTurns[p] = 3;
        return { ok: true };
      case 'cupid':
        this.cupidTurns[p] = 2;
        return { ok: true };
      case 'nightmare':
        this.noCardTurns[o] = 2;
        return { ok: true };
      case 'bloodMoon':
        this.onlyTanTurns[0] = 2;
        this.onlyTanTurns[1] = 2;
        return { ok: true };
      case 'prince':
        this.extraTurns[p] += 1;
        return { ok: true };
      case 'demonHunter': {
        const before = this.hands[o].length;
        const tan = this.hands[o].filter((c) => CARD_BY_ID[c.defId].category === 'tan');
        this.hands[o] = this.hands[o].filter((c) => CARD_BY_ID[c.defId].category !== 'tan');
        this.discard.push(...tan);
        if (tan.length === 0) {
          const own = this.hands[p].filter((c) => CARD_BY_ID[c.defId].category === 'tan');
          this.hands[p] = this.hands[p].filter((c) => CARD_BY_ID[c.defId].category !== 'tan');
          this.discard.push(...own);
          this.log.push({ text: `猎魔人：对方没有贪牌，自己弃掉 ${own.length} 张贪牌`, player: p, kind: 'card' });
        } else {
          this.log.push({ text: `猎魔人：对方弃掉 ${before - this.hands[o].length} 张贪牌`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'timeWolf': {
        const got = this.draw(p, 1);
        this.playBudget += 2;
        this.log.push({ text: `蚀时狼妃：摸 ${got} 张，本回合可再用 2 张牌`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'magician': {
        const mine = this.hands[p];
        this.hands[p] = this.hands[o];
        this.hands[o] = mine;
        this.log.push({ text: '魔术师：交换双方手牌', player: p, kind: 'card' });
        return { ok: true };
      }
      default:
        return { ok: false, msg: '这张牌的效果还没实现' };
    }
  }

  private enterPlacing(): void {
    this.stonesLeft = this.basePlacement() + this.extraPlacement + this.placeBonus;
    this.phase = 'placing';
    this.log.push({
      text: `${PLAYER_NAMES[this.current]}落子阶段，需落 ${this.stonesLeft} 子`,
      player: this.current,
    });
  }

  canPlace(x: number, y: number): boolean {
    return this.phase === 'placing' && this.stonesLeft > 0 && this.board.isEmpty(x, y);
  }

  place(x: number, y: number): boolean {
    if (!this.canPlace(x, y)) return false;
    this.board.place(x, y, this.current);
    this.lastPlacement = { x, y };
    this.stonesLeft--;
    if (this.stonesLeft === 0) this.settleTurn();
    return true;
  }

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

    if (this.extraTurns[p] > 0) {
      this.extraTurns[p]--;
      this.log.push({ text: `${PLAYER_NAMES[p]}获得额外回合`, player: p, kind: 'info' });
      this.beginTurn();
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

  emptyCells(): Coord[] {
    return this.board.emptyCells();
  }
}
