/** 对局状态机：出牌阶段、选目标、落子、五连摸牌、加速、胜负。 */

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
  free?: boolean;
}

export type PendingKind = 'enemyStones' | 'ownStones' | 'enemyCards' | 'ownCards';

export interface Pending {
  player: Player;
  kind: PendingKind;
  prompt: string;
  min: number;
  max: number;
  effect: string;
  stage: number;
  data: Record<string, unknown>;
}

export const HAND_LIMIT = 7;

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

const keyToCoord = (k: number): Coord => ({ x: k % 16, y: Math.floor(k / 16) });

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

  playBudget = 0;
  playedAny = false;
  playedTanThisTurn = false;
  turnNoCard = false;
  turnOnlyTan = false;
  extraPlacement = 0;
  placeBonus = 0;
  stonesLeft = 0;

  noCardTurns: [number, number] = [0, 0];
  onlyTanTurns: [number, number] = [0, 0];
  cupidTurns: [number, number] = [0, 0];
  wolfWitchTurns: [number, number] = [0, 0];
  extraTurns: [number, number] = [0, 0];
  knightDebuff: [number, number] = [0, 0];
  crowTax: [number, number] = [0, 0];
  forcedCard: [number | null, number | null] = [null, null];

  /** 等待玩家做选择的效果。 */
  pending: Pending | null = null;

  /** 每个玩家最近一个回合落下的棋子，供「暗恋者」使用。 */
  lastTurnStones: [Coord[], Coord[]] = [[], []];
  private currentTurnStones: Coord[] = [];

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
    this.knightDebuff = [0, 0];
    this.crowTax = [0, 0];
    this.forcedCard = [null, null];
    this.lastTurnStones = [[], []];
    this.pending = null;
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
    if (drawn > 0) this.checkCommoner(player);
    return drawn;
  }

  /** 平民/老流氓：手牌里有 2 张当回合立刻弃 2 摸 3。 */
  private checkCommoner(p: Player): void {
    for (let guard = 0; guard < 6; guard++) {
      const commons = this.hands[p].filter((c) => c.defId === 'commoner' || c.defId === 'oldRogue');
      if (commons.length < 2) return;
      const pick = commons.slice(0, 2);
      for (const card of pick) {
        const i = this.hands[p].findIndex((c) => c.uid === card.uid);
        if (i >= 0) this.hands[p].splice(i, 1);
        this.discard.push(card);
      }
      const got = this.draw(p, 3);
      this.log.push({ text: `平民：弃 2 张摸 ${got} 张`, player: p, kind: 'card' });
    }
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
    if (this.forcedCard[p] !== null) this.playBudget = 1;
    this.playedAny = false;
    this.playedTanThisTurn = false;
    this.extraPlacement = 0;
    this.stonesLeft = 0;
    this.phase = 'play';
    this.currentTurnStones = [];

    const notes: string[] = [];
    if (this.turnNoCard) notes.push('禁用出牌');
    if (this.turnOnlyTan) notes.push('只能出贪牌且不能摸牌');
    if (cupid) notes.push('出牌数 +1');
    if (this.placeBonus) notes.push(`额外落 ${this.placeBonus} 子`);
    if (this.forcedCard[p] !== null) notes.push('被狼美人指定出牌');
    this.log.push({
      text: `第 ${this.round} 轮 · ${PLAYER_NAMES[p]}回合${notes.length ? `（${notes.join('、')}）` : ''}`,
      player: p,
    });
  }

  canDraw(): boolean {
    return this.phase === 'play' && !this.playedAny && !this.turnOnlyTan && !this.pending;
  }

  canEndPlay(): boolean {
    return this.phase === 'play' && !this.pending;
  }

  canPlay(uid: number): boolean {
    if (this.phase !== 'play' || this.pending || this.playBudget <= 0 || this.turnNoCard) return false;
    const card = this.hands[this.current].find((c) => c.uid === uid);
    if (!card) return false;
    const def = CARD_BY_ID[card.defId];
    if (!def || def.timing !== 'prePlace') return false;
    if (this.turnOnlyTan && def.category !== 'tan') return false;
    if (this.forcedCard[this.current] !== null && this.forcedCard[this.current] !== uid) return false;
    return true;
  }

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
    if (this.pending) return { ok: false, msg: '请先完成选择' };
    this.enterPlacing();
    return { ok: true };
  }

  playCard(uid: number): PlayResult {
    if (this.phase !== 'play') return { ok: false, msg: '现在不在出牌阶段' };
    if (this.pending) return { ok: false, msg: '请先完成当前选择' };
    if (this.turnNoCard) return { ok: false, msg: '你本回合不能使用牌' };
    if (this.playBudget <= 0) return { ok: false, msg: '本回合出牌次数已用完' };
    const idx = this.hands[this.current].findIndex((c) => c.uid === uid);
    if (idx < 0) return { ok: false, msg: '手牌里没有这张' };
    const card = this.hands[this.current][idx];
    const def = CARD_BY_ID[card.defId];
    if (def.timing !== 'prePlace') return { ok: false, msg: '这张牌只能在响应时使用' };
    if (this.turnOnlyTan && def.category !== 'tan') return { ok: false, msg: '本回合只能使用贪牌' };
    if (this.forcedCard[this.current] !== null && this.forcedCard[this.current] !== uid) {
      return { ok: false, msg: '狼美人指定了你这回合只能出那张牌' };
    }

    // 乌鸦：出牌前必须先弃一张
    if (this.crowTax[this.current] > 0 && this.hands[this.current].length > 1) {
      this.crowTax[this.current]--;
      const sacrificed = this.hands[this.current].find((c) => c.uid !== uid);
      if (sacrificed) {
        const i = this.hands[this.current].findIndex((c) => c.uid === sacrificed.uid);
        this.hands[this.current].splice(i, 1);
        this.discard.push(sacrificed);
        this.log.push({ text: `乌鸦：先弃置 ${cardName(sacrificed)}`, player: this.current, kind: 'card' });
      }
    }

    this.hands[this.current].splice(this.hands[this.current].findIndex((c) => c.uid === uid), 1);
    this.log.push({ text: `打出 ${def.name}`, player: this.current, kind: 'card' });
    if (def.category === 'tan') this.playedTanThisTurn = true;

    // 骑士：被指定的回合里出的第一张贪牌无效
    if (this.knightDebuff[this.current] > 0 && def.category === 'tan') {
      this.knightDebuff[this.current] = 0;
      this.discard.push(card);
      this.playBudget--;
      this.playedAny = true;
      this.log.push({ text: '骑士：这张贪牌被无效', player: other(this.current), kind: 'card' });
      return { ok: true };
    }

    const res = this.applyCard(def.id, this.current);
    this.discard.push(card);
    if (!res.ok) return res;

    if (!res.free) this.playBudget--;
    this.playedAny = true;
    return res;
  }

  // ---------- 选目标 ----------

  choose(sel: number[]): PlayResult {
    const pd = this.pending;
    if (!pd) return { ok: false, msg: '现在没有待选择的效果' };
    if (sel.length < pd.min || sel.length > pd.max) {
      return { ok: false, msg: `需要选择 ${pd.min === pd.max ? pd.min : `${pd.min}-${pd.max}`} 项` };
    }
    this.pending = null;
    return this.finishChoice(pd, sel);
  }

  private finishChoice(pd: Pending, sel: number[]): PlayResult {
    const p = pd.player;
    const o = other(p);
    switch (pd.effect) {
      case 'witch': {
        let n = 0;
        for (const k of sel) {
          const c = keyToCoord(k);
          if (this.board.get(c.x, c.y) === o && this.board.remove(c.x, c.y)) n++;
        }
        this.log.push({ text: `女巫：消除对方 ${n} 子`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'whiteWolfKing-own': {
        let n = 0;
        for (const k of sel) {
          const c = keyToCoord(k);
          if (this.board.get(c.x, c.y) === p && this.board.remove(c.x, c.y)) n++;
        }
        this.log.push({ text: `白狼王：消除自己 ${n} 子`, player: p, kind: 'card' });
        this.pending = {
          player: p,
          kind: 'enemyStones',
          prompt: '选择要消除的对方棋子（最多 5 颗）',
          min: 0,
          max: 5,
          effect: 'whiteWolfKing-enemy',
          stage: 2,
          data: {},
        };
        return { ok: true };
      }
      case 'whiteWolfKing-enemy': {
        let n = 0;
        for (const k of sel) {
          const c = keyToCoord(k);
          if (this.board.get(c.x, c.y) === o && this.board.remove(c.x, c.y)) n++;
        }
        this.log.push({ text: `白狼王：消除对方 ${n} 子`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'wolfBeauty': {
        const uid = sel[0];
        const card = this.hands[o].find((c) => c.uid === uid);
        if (!card) return { ok: false, msg: '对方手牌没有这张' };
        const def = CARD_BY_ID[card.defId];
        this.log.push({ text: `狼美人：展示对方 ${def.name}`, player: p, kind: 'card' });
        if (def.category === 'yi' || def.category === 'tan') {
          this.forcedCard[o] = uid;
          this.log.push({ text: `对方下回合只能出 ${def.name}`, player: p, kind: 'card' });
        } else {
          const i = this.hands[o].findIndex((c) => c.uid === uid);
          this.hands[o].splice(i, 1);
          this.discard.push(card);
          this.log.push({ text: `对方这张不是义/贪，丢弃`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'wildChild': {
        const uid = sel[0];
        const card = this.hands[o].find((c) => c.uid === uid);
        if (!card) return { ok: false, msg: '对方手牌没有这张' };
        const def = CARD_BY_ID[card.defId];
        this.log.push({ text: `野孩子：展示对方 ${def.name}`, player: p, kind: 'card' });
        if (def.category === 'tan') {
          this.extraPlacement += 4;
          this.log.push({ text: '是贪牌，额外落 4 子', player: p, kind: 'card' });
        } else {
          const got = this.draw(p, 2);
          this.log.push({ text: `不是贪牌，摸 ${got} 张`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'miracleMerchant-gain': {
        const uid = sel[0];
        const i = this.hands[o].findIndex((c) => c.uid === uid);
        if (i < 0) return { ok: false, msg: '对方手牌没有这张' };
        const [card] = this.hands[o].splice(i, 1);
        this.hands[p].push(card);
        this.log.push({ text: `奇迹商人：获得对方 ${cardName(card)}`, player: p, kind: 'card' });
        this.pending = {
          player: p,
          kind: 'ownCards',
          prompt: '选择要还回去的一张手牌',
          min: 1,
          max: 1,
          effect: 'miracleMerchant-give',
          stage: 2,
          data: { gained: uid },
        };
        return { ok: true };
      }
      case 'miracleMerchant-give': {
        const uid = sel[0];
        const i = this.hands[p].findIndex((c) => c.uid === uid);
        if (i < 0) return { ok: false, msg: '手牌里没有这张' };
        const [card] = this.hands[p].splice(i, 1);
        this.hands[o].push(card);
        const gained = pd.data.gained as number;
        if (card.uid !== gained) {
          const got = this.draw(p, 1);
          this.log.push({ text: `奇迹商人：还牌不同，摸 ${got} 张`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'thief': {
        let n = 0;
        for (const uid of sel) {
          const i = this.hands[o].findIndex((c) => c.uid === uid);
          if (i >= 0) {
            const [card] = this.hands[o].splice(i, 1);
            this.hands[p].push(card);
            this.log.push({ text: `盗贼：获得 ${cardName(card)}`, player: p, kind: 'card' });
            n++;
          }
        }
        if (n > 0) this.checkCommoner(p);
        return { ok: true };
      }
      default:
        return { ok: false, msg: '未知的选择' };
    }
  }

  // ---------- 卡牌效果 ----------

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
      case 'magician': {
        const mine = this.hands[p];
        this.hands[p] = this.hands[o];
        this.hands[o] = mine;
        this.log.push({ text: '魔术师：交换双方手牌', player: p, kind: 'card' });
        return { ok: true };
      }
      case 'demonHunter': {
        const tan = this.hands[o].filter((c) => CARD_BY_ID[c.defId].category === 'tan');
        this.hands[o] = this.hands[o].filter((c) => CARD_BY_ID[c.defId].category !== 'tan');
        this.discard.push(...tan);
        if (tan.length === 0) {
          const own = this.hands[p].filter((c) => CARD_BY_ID[c.defId].category === 'tan');
          this.hands[p] = this.hands[p].filter((c) => CARD_BY_ID[c.defId].category !== 'tan');
          this.discard.push(...own);
          this.log.push({ text: `猎魔人：对方没有贪牌，自己弃掉 ${own.length} 张贪牌`, player: p, kind: 'card' });
        } else {
          this.log.push({ text: `猎魔人：对方弃掉 ${tan.length} 张贪牌`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'timeWolf': {
        const got = this.draw(p, 1);
        this.playBudget += 2;
        this.log.push({ text: `蚀时狼妃：摸 ${got} 张，本回合可再用 2 张牌`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'seer': {
        const names = this.hands[o].map((c) => cardName(c)).join('、') || '空';
        this.log.push({ text: `预言家：对方手牌 ${names}`, player: p, kind: 'card' });
        const hasTan = this.hands[o].some((c) => CARD_BY_ID[c.defId].category === 'tan');
        const hasFox = this.hands[o].some((c) => c.defId === 'foxSpirit');
        if (!hasTan && !hasFox) {
          this.log.push({ text: '预言家：对方没有贪牌也没有咒狐，本次不占出牌次数', player: p, kind: 'card' });
          return { ok: true, free: true };
        }
        return { ok: true };
      }
      case 'knight':
        this.knightDebuff[o] = 1;
        this.log.push({ text: '骑士：对方下回合出贪牌会被无效', player: p, kind: 'card' });
        return { ok: true };
      case 'crow':
        this.crowTax[o] = 2;
        this.log.push({ text: '乌鸦：对方接下来两次出牌要先弃一张', player: p, kind: 'card' });
        return { ok: true };
      case 'secretAdmirer': {
        let n = 0;
        for (const c of this.lastTurnStones[o]) {
          if (this.board.convert(c.x, c.y, p)) n++;
        }
        this.lastTurnStones[o] = [];
        this.log.push({ text: `暗恋者：把对方上回合的 ${n} 颗子变成自己的`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'wildChild':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '野孩子：选择展示对方一张手牌',
          min: 1,
          max: 1,
          effect: 'wildChild',
          stage: 1,
          data: {},
        };
        return { ok: true, free: true };
      case 'gravedigger':
        this.useRandomCard(p, 'discard', 'yi');
        return { ok: true };
      case 'gargoyle':
        this.useRandomCard(p, 'deck', 'tan');
        return { ok: true };
      case 'witch':
        this.pending = {
          player: p,
          kind: 'enemyStones',
          prompt: '女巫：选择要消除的对方棋子（0-2 颗）',
          min: 0,
          max: 2,
          effect: 'witch',
          stage: 1,
          data: {},
        };
        return { ok: true };
      case 'whiteWolfKing':
        this.pending = {
          player: p,
          kind: 'ownStones',
          prompt: '白狼王：先选择要消除的自己棋子（0-2 颗）',
          min: 0,
          max: 2,
          effect: 'whiteWolfKing-own',
          stage: 1,
          data: {},
        };
        return { ok: true };
      case 'wolfBeauty':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '狼美人：选择展示对方一张手牌',
          min: 1,
          max: 1,
          effect: 'wolfBeauty',
          stage: 1,
          data: {},
        };
        return { ok: true };
      case 'miracleMerchant':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '奇迹商人：选择获得对方一张手牌',
          min: 1,
          max: 1,
          effect: 'miracleMerchant-gain',
          stage: 1,
          data: {},
        };
        return { ok: true };
      case 'thief':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '盗贼：选择获得对方两张手牌',
          min: 1,
          max: 2,
          effect: 'thief',
          stage: 1,
          data: {},
        };
        return { ok: true };
      default:
        return { ok: false, msg: '这张牌的效果还没实现' };
    }
  }

  /** 守墓人 / 石像鬼：随机取牌使用，按类别决定是否继续。 */
  private useRandomCard(p: Player, from: 'discard' | 'deck', recur: 'yi' | 'tan'): void {
    for (let guard = 0; guard < 8; guard++) {
      const src = from === 'discard' ? this.discard : this.deck;
      if (src.length === 0) {
        this.log.push({ text: from === 'discard' ? '弃牌堆是空的，无事发生' : '牌堆是空的，无事发生', player: p, kind: 'card' });
        return;
      }
      const idx = Math.floor(this.rng() * src.length);
      const [card] = src.splice(idx, 1);
      const def = CARD_BY_ID[card.defId];
      this.log.push({ text: `随机使用 ${def.name}`, player: p, kind: 'card' });
      if (def.timing !== 'prePlace') {
        this.hands[p].push(card);
        this.log.push({ text: `${def.name} 不能主动使用，加入手牌`, player: p, kind: 'card' });
        return;
      }
      const res = this.applyCard(def.id, p);
      this.discard.push(card);
      if (!res.ok || this.pending) return;
      if (def.category !== recur) return;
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
    return this.phase === 'placing' && !this.pending && this.stonesLeft > 0 && this.board.isEmpty(x, y);
  }

  place(x: number, y: number): boolean {
    if (!this.canPlace(x, y)) return false;
    this.board.place(x, y, this.current);
    this.lastPlacement = { x, y };
    this.currentTurnStones.push({ x, y });
    this.stonesLeft--;
    if (this.stonesLeft === 0) this.settleTurn();
    return true;
  }

  private settleTurn(): void {
    const p = this.current;
    this.lastTurnStones[p] = this.currentTurnStones;
    this.currentTurnStones = [];

    // 骑士：对方这回合没出贪牌，则摸 2
    if (this.knightDebuff[p] > 0) {
      if (!this.playedTanThisTurn) {
        const got = this.draw(other(p), 2);
        this.log.push({ text: `骑士：对方没出贪牌，摸 ${got} 张`, player: other(p), kind: 'card' });
      }
      this.knightDebuff[p] = 0;
    }
    if (this.forcedCard[p] !== null) this.forcedCard[p] = null;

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

  optionCoords(kind: PendingKind, player: Player): Coord[] {
    if (kind === 'enemyStones') return this.board.stonesOf(other(player));
    if (kind === 'ownStones') return this.board.stonesOf(player);
    return [];
  }

  optionCards(kind: PendingKind, player: Player): CardInstance[] {
    if (kind === 'enemyCards') return this.hands[other(player)];
    if (kind === 'ownCards') return this.hands[player];
    return [];
  }
}
