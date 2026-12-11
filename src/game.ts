/** 对局状态机：出牌阶段、选目标、落子、五连摸牌、加速、胜负。 */

import { Board, LineScorer, other, PLAYER_NAMES, keyOf, type Coord, type Player } from './board.ts';
import { CARDS, CARD_BY_ID, makeCard, cardName, type CardInstance } from './cards.ts';

export type Phase = 'turnStart' | 'play' | 'placing' | 'window' | 'over';

export interface LogEntry {
  text: string;
  player?: Player;
  kind?: 'info' | 'card' | 'win' | 'start';
  /** 记录发生时的轮次，用来裁剪对局记录。 */
  round?: number;
}

export interface PlayResult {
  ok: boolean;
  msg?: string;
  free?: boolean;
}

export type PendingKind = 'enemyStones' | 'ownStones' | 'enemyCards' | 'ownCards' | 'cell' | 'guard';

export interface Pending {
  player: Player;
  kind: PendingKind;
  prompt: string;
  min: number;
  max: number;
  effect: string;
  stage: number;
  data: Record<string, unknown>;
  /** 选项是否隐藏牌面（盗贼、奇迹商人这类盲选）。 */
  hidden?: boolean;
  /** 不允许选的 uid（例如乌鸦弃牌时不能弃掉要打出的那张）。 */
  exclude?: number[];
}

export type WindowKind = 'card' | 'judge';

export interface StackItem {
  player: Player;
  cardId: string;
  uid: number;
  card: CardInstance;
  negated: boolean;
  reflected: boolean;
}

export interface ReactionWindow {
  kind: WindowKind;
  /** 触发方：出牌的人 / 达成十字连线的人。 */
  caster: Player;
  /** 当前该谁响应。 */
  priority: Player;
  passes: number;
  stack: StackItem[];
  /** 被响应的那张主动牌（判定窗口为空）。 */
  triggerCardId: string;
  triggerCard: CardInstance | null;
  /** 这张主动牌是否会消除棋子（决定守卫是否可用）。 */
  eliminating: boolean;
  prompt: string;
}

export const HAND_LIMIT = 7;

/** 会消除棋子的主动牌，决定守卫能不能响应。 */
const ELIMINATING = new Set(['witch', 'whiteWolfKing']);

/** 这些牌把对方作为目标，可以被「恶灵骑士」反弹；狼王、狼人这类对自己生效的牌不行。 */
const TARGETS_OPPONENT = new Set([
  'seer',
  'witch',
  'knight',
  'demonHunter',
  'miracleMerchant',
  'thief',
  'nightmare',
  'wolfBeauty',
  'wildChild',
  'secretAdmirer',
  'crow',
  'whiteWolfKing',
]);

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
  /** 是否已经发牌开局（双方到齐后才置为 true）。 */
  started = false;
  /** 开局时间戳，用来区分“新开一局”。 */
  startedAt = 0;
  winner: Player | 'draw' | null = null;
  lastPlacement: Coord | null = null;
  log: LogEntry[] = [];
  firstPlayer: Player = 0;

  playBudget = 0;
  /** 本回合还能做几次「出牌或摸牌」的动作；丘比特会给到 2。 */
  actionsLeft = 1;
  /** 蚀时狼妃给的额外出牌额度：不区分义/贪，也算术牌，用一张少一张。 */
  extraCards = 0;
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
  /** 本回合开始时是否已经背着骑士效果（回合中途才被反弹的不算）。 */
  private knightActive: [boolean, boolean] = [false, false];
  crowTax: [number, number] = [0, 0];
  forcedCard: [number | null, number | null] = [null, null];

  /** 等待玩家做选择的效果。 */
  pending: Pending | null = null;

  /** 术牌响应窗口。 */
  window: ReactionWindow | null = null;

  /** 判定窗口里需要逐个结算的效果队列。 */
  private judgeQueue: { kind: 'hunter' | 'bomber' | 'whiteLady'; player: Player }[] = [];
  /** 带「盗」标记的牌：uid → 持有者与牌实例。 */
  private thiefHeld = new Map<number, { holder: Player; card: CardInstance }>();
  /** 本局被真正“使用”过的牌，因使用离手不触发盗贼惩罚。 */
  private usedUids = new Set<number>();
  /** 因标记牌离手而积压的偷牌结算（存失去牌的一方）。 */
  private thiefQueue: Player[] = [];
  /** 每个玩家「已知在对手手里」的牌 uid。 */
  private knownBy: [Set<number>, Set<number>] = [new Set(), new Set()];
  /** 发初始手牌期间暂停平民的自动结算。 */
  private dealing = false;
  /** 平民触发的特效序号，前端据此播放金光动画。 */
  pulseSeq = 0;
  pulsePlayer: Player | null = null;
  /** 纯白之女这一轮转化出来的棋子坐标，用来判断是否形成新的十字连线。 */
  private judgeConverted: Coord[] = [];
  private judgeConvertedBy: Player | null = null;
  private judgeCaster: Player | null = null;
  private judgeProtected: Player[] = [];

  /** 每个玩家最近一个回合落下的棋子，供「暗恋者」使用。 */
  lastTurnStones: [Coord[], Coord[]] = [[], []];
  private currentTurnStones: Coord[] = [];

  private rng: () => number = Math.random;

  constructor(seed?: number) {
    this.rng = seed === undefined ? Math.random : mulberry32(seed);
  }

  // ---------- 初始化 ----------

  start(): void {
    this.started = true;
    this.startedAt = Date.now();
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
    this.knightActive = [false, false];
    this.crowTax = [0, 0];
    this.forcedCard = [null, null];
    this.lastTurnStones = [[], []];
    this.pending = null;
    this.thiefHeld.clear();
    this.usedUids.clear();
    this.thiefQueue = [];
    this.knownBy = [new Set(), new Set()];
    this.pulseSeq = 0;
    this.pulsePlayer = null;
    this.firstPlayer = this.rng() < 0.5 ? 0 : 1;
    this.current = this.firstPlayer;
    this.dealing = true;
    this.draw(this.firstPlayer, 4);
    this.draw(other(this.firstPlayer), 6);
    this.dealing = false;
    this.ensureOpeningHands();
    this.pushLog({ text: `${PLAYER_NAMES[this.firstPlayer]}先行，先手 4 张 / 后手 6 张`, kind: 'start' });
    this.beginTurn();
  }

  private pushLog(entry: Omit<LogEntry, 'round'>): void {
    this.log.push({ ...entry, round: this.round });
  }

  private shuffle<T>(arr: T[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  // ---------- 牌堆 ----------

  /** 开局手牌里「平民 / 老流氓」最多留一张，多余的洗回牌堆重发。 */
  private ensureOpeningHands(): void {
    this.dealing = true;
    for (const p of [0, 1] as Player[]) {
      for (let guard = 0; guard < 80; guard++) {
        const extras = this.hands[p].filter((c) => c.defId === 'commoner' || c.defId === 'oldRogue');
        if (extras.length <= 1) break;
        for (const card of extras.slice(1)) {
          const i = this.hands[p].findIndex((c) => c.uid === card.uid);
          if (i >= 0) this.hands[p].splice(i, 1);
          this.deck.push(card);
        }
        this.shuffle(this.deck);
        if (this.draw(p, extras.length - 1) === 0) break;
      }
    }
    this.dealing = false;
  }

  draw(player: Player, n: number): number {
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      if (this.deck.length === 0) {
        if (this.discard.length === 0) break;
        this.deck = this.discard;
        this.discard = [];
        this.shuffle(this.deck);
        this.pushLog({ text: '牌堆抽空，弃牌堆洗回', kind: 'info' });
      }
      const card = this.deck.pop();
      if (!card) break;
      this.hands[player].push(card);
      drawn++;
    }
    if (drawn > 0 && !this.dealing) this.checkCommoner(player);
    return drawn;
  }

  /** 平民/老流氓：两平民、或平民+老流氓，都立刻弃掉这 2 张摸 3。 */
  private checkCommoner(p: Player): void {
    for (let guard = 0; guard < 8; guard++) {
      const commons = this.hands[p].filter((c) => c.defId === 'commoner');
      const rogues = this.hands[p].filter((c) => c.defId === 'oldRogue');
      let pick: CardInstance[] = [];
      let label = '';
      if (commons.length > 0 && rogues.length > 0) {
        pick = [commons[0], rogues[0]];
        label = '平民 + 老流氓';
      } else if (commons.length >= 2) {
        pick = commons.slice(0, 2);
        label = '平民';
      } else {
        return;
      }
      for (const card of pick) {
        const i = this.hands[p].findIndex((c) => c.uid === card.uid);
        if (i >= 0) this.hands[p].splice(i, 1);
        this.discard.push(card);
      }
      const got = this.draw(p, 3);
      this.pulseSeq++;
      this.pulsePlayer = p;
      this.pushLog({ text: `${label}：弃 ${pick.length} 张牌，摸 ${got} 张牌`, player: p, kind: 'card' });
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

    // 骑士效果只在本回合开始时已经存在才算数，回合中途被反弹过来的留到下回合
    this.knightActive[p] = this.knightDebuff[p] > 0;

    const cupid = this.cupidTurns[p] > 0;
    if (cupid) this.cupidTurns[p]--;

    this.placeBonus = 0;
    if (this.wolfWitchTurns[p] > 0) {
      this.placeBonus = 1;
      this.wolfWitchTurns[p]--;
    }

    this.playBudget = 1 + (cupid ? 1 : 0);
    this.actionsLeft = 1 + (cupid ? 1 : 0);
    this.extraCards = 0;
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
    if (cupid) notes.push('可额外出牌或摸牌一次');
    if (this.placeBonus) notes.push(`额外落 ${this.placeBonus} 子`);
    if (this.forcedCard[p] !== null) notes.push('被狼美人指定出牌');
    this.pushLog({
      text: `第 ${this.round} 轮 · ${PLAYER_NAMES[p]}回合${notes.length ? `（${notes.join('、')}）` : ''}`,
      player: p,
    });
  }

  canDraw(): boolean {
    return this.phase === 'play' && this.actionsLeft > 0 && !this.turnOnlyTan && !this.pending;
  }

  /** 回合开始必须出牌或摸牌，只有以下几种情况才允许直接落子。 */
  canEndPlay(): boolean {
    if (this.phase !== 'play' || this.pending) return false;
    if (this.playedAny) return true;
    // 血月使徒：规则写明不出牌就直接进入落子
    if (this.turnOnlyTan) return true;
    const playable = this.hands[this.current].some((c) => this.canPlay(c.uid));
    if (!playable && !this.canDraw()) return true; // 手里没牌可出、也摸不了，兜底放行
    return false;
  }

  canPlay(uid: number): boolean {
    if (this.phase !== 'play' || this.pending || this.turnNoCard) return false;
    if (this.actionsLeft <= 0 && this.extraCards <= 0) return false;
    if (this.playBudget <= 0 && this.extraCards <= 0) return false;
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
    this.playedAny = true;
    this.actionsLeft--;
    if (this.actionsLeft > 0) {
      // 丘比特：这次摸牌算额外动作，之后还能继续出牌
      this.playBudget = Math.min(this.playBudget, this.actionsLeft);
      return { ok: true };
    }
    this.playBudget = 0;
    this.enterPlacing();
    return { ok: true };
  }

  endPlay(): PlayResult {
    if (this.phase !== 'play') return { ok: false, msg: '现在不在出牌阶段' };
    if (this.pending) return { ok: false, msg: '请先完成选择' };
    if (!this.canEndPlay()) return { ok: false, msg: '本回合必须先出一张牌或摸一张牌' };
    this.enterPlacing();
    this.postAction();
    return { ok: true };
  }

  playCard(uid: number, skipCrow = false): PlayResult {
    if (this.phase !== 'play') return { ok: false, msg: '现在不在出牌阶段' };
    if (this.pending) return { ok: false, msg: '请先完成当前选择' };
    if (this.turnNoCard) return { ok: false, msg: '你本回合不能使用牌' };
    if (this.playBudget <= 0 && this.extraCards <= 0) return { ok: false, msg: '本回合出牌次数已用完' };
    const idx = this.hands[this.current].findIndex((c) => c.uid === uid);
    if (idx < 0) return { ok: false, msg: '手牌里没有这张' };
    const card = this.hands[this.current][idx];
    const def = CARD_BY_ID[card.defId];
    if (def.timing !== 'prePlace') return { ok: false, msg: '这张牌只能在响应时使用' };
    if (this.turnOnlyTan && def.category !== 'tan') return { ok: false, msg: '本回合只能使用贪牌' };
    if (this.forcedCard[this.current] !== null && this.forcedCard[this.current] !== uid) {
      return { ok: false, msg: '狼美人指定了你这回合只能出那张牌' };
    }

    // 乌鸦：出牌前必须先弃一张（由玩家自己挑）
    if (!skipCrow && this.crowTax[this.current] > 0) {
      if (this.hands[this.current].length <= 1) {
        return { ok: false, msg: '乌鸦：必须先弃一张牌，但手里只剩这一张，无法出牌' };
      }
      this.pending = {
        player: this.current,
        kind: 'ownCards',
        prompt: '乌鸦诅咒：出牌前必须先弃一张，再打出这张',
        min: 1,
        max: 1,
        effect: 'crow-discard',
        stage: 1,
        data: { uid },
      };
      return { ok: true };
    }

    this.hands[this.current].splice(this.hands[this.current].findIndex((c) => c.uid === uid), 1);
    this.usedUids.add(uid);
    this.pushLog({ text: `打出 ${def.name}`, player: this.current, kind: 'card' });
    if (def.category === 'tan') this.playedTanThisTurn = true;

    // 骑士：被指定的回合里出的第一张贪牌无效
    if (this.knightDebuff[this.current] > 0 && def.category === 'tan') {
      this.knightDebuff[this.current] = 0;
      this.knightActive[this.current] = false;
      this.discard.push(card);
      this.playBudget--;
      this.actionsLeft = Math.max(0, this.actionsLeft - 1);
      this.playedAny = true;
      this.pushLog({ text: '骑士：这张贪牌被无效', player: other(this.current), kind: 'card' });
      this.maybeAutoPlacing();
      return { ok: true };
    }

    const free = this.isFreeCard(def.id, this.current);
    // 狼妃额度优先消耗；狼妃自己算普通出牌，不占这 2 张
    if (this.extraCards > 0 && def.id !== 'timeWolf') this.extraCards--;
    else if (!free) this.playBudget--;
    // 免费的牌不占本次动作，玩家还能继续出牌或摸牌
    if (!free) this.actionsLeft = Math.max(0, this.actionsLeft - 1);
    this.playedAny = true;

    const caster = this.current;
    this.phase = 'window';
    this.window = {
      kind: 'card',
      caster,
      priority: other(caster),
      passes: 0,
      stack: [{ player: caster, cardId: def.id, uid, card, negated: false, reflected: false }],
      triggerCardId: def.id,
      triggerCard: card,
      eliminating: ELIMINATING.has(def.id),
      prompt: `${PLAYER_NAMES[caster]}使用 ${def.name}`,
    };
    this.advanceWindow();
    this.maybeAutoPlacing();
    return { ok: true };
  }

  private isFreeCard(id: string, p: Player): boolean {
    if (id === 'wildChild') return true;
    if (id === 'seer') {
      const o = other(p);
      const hasTan = this.hands[o].some((c) => CARD_BY_ID[c.defId].category === 'tan');
      const hasFox = this.hands[o].some((c) => c.defId === 'foxSpirit');
      return !hasTan && !hasFox;
    }
    return false;
  }

  private executeCard(
    id: string,
    actor: Player,
    card: CardInstance,
    flags: { protectedPlayers?: Player[] },
  ): PlayResult {
    const res = this.applyCard(id, actor, flags);
    this.discard.push(card);
    if (this.phase === 'window') this.phase = 'play';
    return res;
  }

  // ---------- 术牌响应窗口 ----------

  private reactionIds(kind: WindowKind, eliminating: boolean): string[] {
    if (kind === 'judge') return ['idiot', 'dreamweaver', 'undeadKnight', 'hunter', 'bomber', 'whiteLady', 'guard'];
    const ids = ['idiot', 'dreamweaver', 'undeadKnight'];
    if (eliminating) ids.push('guard');
    return ids;
  }

  reactionCards(player: Player): CardInstance[] {
    const w = this.window;
    if (!w) return [];
    // 被乌鸦诅咒且只剩一张牌时，无法使用任何牌
    if (this.crowTax[player] > 0 && this.hands[player].length <= 1) return [];
    const ids = this.reactionIds(w.kind, w.eliminating);
    const top = w.stack[w.stack.length - 1];
    const topIsShu = top ? CARD_BY_ID[top.cardId]?.category === 'shu' : false;
    // 恶灵骑士只对「对方以你为目标的非术牌」生效
    const canReflect = !!(
      top &&
      top.player !== player &&
      !topIsShu &&
      TARGETS_OPPONENT.has(top.cardId)
    );
    return this.hands[player].filter((c) => {
      // 摄梦人只能反制术牌（包括判定窗口里的第一张术牌）
      if (c.defId === 'dreamweaver') return topIsShu;
      if (c.defId === 'undeadKnight') return canReflect;
      // 猎人 / 炸弹人 / 纯白之女都是「拆线」牌，只能由没达成连线的一方使用
      if (c.defId === 'hunter' || c.defId === 'bomber' || c.defId === 'whiteLady') {
        return w.kind === 'judge' && player !== w.caster;
      }
      // 守卫只在自己棋子真的要被消除时才有意义：
      // 判定窗口里要等对方先打出猎人/炸弹人；普通响应要等消除类牌打出
      if (c.defId === 'guard') {
        // 守卫改成在消除目标确定后单独询问，不再出现在响应窗口里
        return false;
      }
      return ids.includes(c.defId);
    });
  }

  private hasReaction(player: Player): boolean {
    return this.reactionCards(player).length > 0;
  }

  private advanceWindow(): void {
    const w = this.window;
    if (!w) return;
    if (w.passes >= 2) {
      this.resolveWindow();
      return;
    }
    // 不能响应自己刚打出的那张牌：栈顶是本人时直接当作放弃
    const top = w.stack[w.stack.length - 1];
    const respondingToOwn = top !== undefined && top.player === w.priority;
    if (respondingToOwn || !this.hasReaction(w.priority)) {
      w.passes++;
      w.priority = other(w.priority);
      this.advanceWindow();
    }
  }

  respond(uid: number | null, skipCrow = false): PlayResult {
    const w = this.window;
    if (!w) return { ok: false, msg: '现在没有响应窗口' };
    if (this.pending && !skipCrow) return { ok: false, msg: '请先完成当前选择' };
    if (uid === null) {
      w.passes++;
      w.priority = other(w.priority);
      this.advanceWindow();
      this.postAction();
      this.maybeAutoPlacing();
      return { ok: true };
    }
    const card = this.hands[w.priority].find((c) => c.uid === uid);
    if (!card) return { ok: false, msg: '手牌里没有这张' };
    const allowed = skipCrow
      ? this.reactionIds(w.kind, w.eliminating).includes(card.defId)
      : this.reactionCards(w.priority).some((c) => c.uid === uid);
    if (!allowed) return { ok: false, msg: '这张牌现在不能用' };

    // 乌鸦：术牌也算“使用牌”，响应前同样要先弃一张
    if (!skipCrow && this.crowTax[w.priority] > 0) {
      if (this.hands[w.priority].length <= 1) {
        return { ok: false, msg: '乌鸦：必须先弃一张，但手里只剩这张，无法响应' };
      }
      this.pending = {
        player: w.priority,
        kind: 'ownCards',
        prompt: '乌鸦诅咒：响应前必须先弃一张，再打出这张术牌',
        min: 1,
        max: 1,
        effect: 'crow-respond',
        stage: 1,
        data: { uid },
        exclude: [uid],
      };
      return { ok: true };
    }

    const i = this.hands[w.priority].findIndex((c) => c.uid === uid);
    this.hands[w.priority].splice(i, 1);
    this.usedUids.add(uid);
    this.pushLog({ text: `${PLAYER_NAMES[w.priority]}响应打出 ${cardName(card)}`, player: w.priority, kind: 'card' });
    w.stack.push({ player: w.priority, cardId: card.defId, uid, card, negated: false, reflected: false });
    w.prompt = `${PLAYER_NAMES[w.priority]}使用 ${cardName(card)}`;
    w.priority = other(w.priority);
    w.passes = 0;
    this.advanceWindow();
    this.postAction();
    this.maybeAutoPlacing();
    return { ok: true };
  }

  private resolveWindow(): void {
    const w = this.window;
    if (!w) return;
    this.window = null;

    if (w.kind === 'card') {
      this.resolveCardWindow(w);
    } else {
      this.resolveJudgeWindow(w);
    }
  }

  private resolveCardWindow(w: ReactionWindow): void {
    const stack = w.stack;
    const stolen = new Set<number>();
    const protectedPlayers: Player[] = [];

    for (let i = stack.length - 1; i >= 1; i--) {
      const it = stack[i];
      if (it.negated) continue;
      const prev = stack[i - 1];
      if (it.cardId === 'idiot') {
        prev.negated = true;
        this.pushLog({ text: `白痴：无效了 ${CARD_BY_ID[prev.cardId]?.name ?? '这张牌'}`, player: it.player, kind: 'card' });
      } else if (it.cardId === 'dreamweaver') {
        prev.negated = true;
        stolen.add(i - 1);
        this.hands[it.player].push(prev.card);
        this.pushLog({ text: `摄梦人：无效并夺走 ${CARD_BY_ID[prev.cardId]?.name ?? '这张牌'}`, player: it.player, kind: 'card' });
      } else if (it.cardId === 'undeadKnight') {
        prev.negated = true;
        prev.reflected = true;
        this.pushLog({ text: `恶灵骑士：${CARD_BY_ID[prev.cardId]?.name ?? '这张牌'}被反弹`, player: it.player, kind: 'card' });
      } else if (it.cardId === 'guard') {
        protectedPlayers.push(it.player);
        const got = this.draw(it.player, 1);
        this.pushLog({ text: `守卫：自己的棋子不会被这次消除波及，摸 ${got} 张牌`, player: it.player, kind: 'card' });
      }
    }

    for (let i = 1; i < stack.length; i++) {
      if (!stolen.has(i)) this.discard.push(stack[i].card);
    }

    this.phase = 'play';
    const trigger = stack.length > 0 ? stack[0] : null;
    if (trigger && trigger.negated && !trigger.reflected) {
      this.discard.push(w.triggerCard!);
      this.pushLog({ text: `${CARD_BY_ID[w.triggerCardId]?.name ?? '这张牌'}被无效`, player: w.caster, kind: 'card' });
      return;
    }
    const actor = trigger?.reflected ? other(w.caster) : w.caster;
    if (trigger?.reflected) {
      this.discard.push(w.triggerCard!);
      this.pushLog({ text: `效果反弹，改由 ${PLAYER_NAMES[actor]} 承受`, kind: 'card' });
      this.applyCard(w.triggerCardId, actor, { protectedPlayers }).ok;
      return;
    }
    this.executeCard(w.triggerCardId, actor, w.triggerCard!, { protectedPlayers });
  }

  private resolveJudgeWindow(w: ReactionWindow): void {
    const stack = w.stack;
    const stolen = new Set<number>();
    const protectedPlayers: Player[] = [];
    const queue: { kind: 'hunter' | 'bomber' | 'whiteLady'; player: Player }[] = [];

    for (let i = stack.length - 1; i >= 0; i--) {
      const it = stack[i];
      if (it.negated) continue;
      if (it.cardId === 'idiot' && i > 0) {
        stack[i - 1].negated = true;
        this.pushLog({ text: `白痴：无效了 ${CARD_BY_ID[stack[i - 1].cardId]?.name ?? '这张牌'}`, player: it.player, kind: 'card' });
        continue;
      }
      if (it.cardId === 'dreamweaver' && i > 0) {
        stack[i - 1].negated = true;
        stolen.add(i - 1);
        this.hands[it.player].push(stack[i - 1].card);
        continue;
      }
      if (it.cardId === 'undeadKnight' && i > 0) {
        stack[i - 1].negated = true;
        continue;
      }
      if (it.cardId === 'guard') {
        protectedPlayers.push(it.player);
        const got = this.draw(it.player, 1);
        this.pushLog({ text: `守卫：保护自己的棋子，摸 ${got} 张牌`, player: it.player, kind: 'card' });
        continue;
      }
      if (it.cardId === 'hunter') queue.push({ kind: 'hunter', player: it.player });
      else if (it.cardId === 'bomber') queue.push({ kind: 'bomber', player: it.player });
      else if (it.cardId === 'whiteLady') queue.push({ kind: 'whiteLady', player: it.player });
    }

    for (let i = 0; i < stack.length; i++) {
      if (!stolen.has(i)) this.discard.push(stack[i].card);
    }

    this.judgeCaster = w.caster;
    this.judgeProtected = protectedPlayers;
    this.judgeQueue = queue;
    this.pumpJudge();
  }

  private openJudgeWindow(p: Player): void {
    this.phase = 'window';
    this.judgeConverted = [];
    this.judgeConvertedBy = null;
    this.window = {
      kind: 'judge',
      caster: p,
      priority: other(p),
      passes: 0,
      stack: [],
      triggerCardId: '',
      triggerCard: null,
      eliminating: true,
      prompt: `${PLAYER_NAMES[p]}达成十字连线，判定窗口开启`,
    };
    this.advanceWindow();
  }

  /** 逐个结算判定窗口里的效果，需要选目标的会挂起等玩家操作。 */
  private pumpJudge(): void {
    while (this.judgeQueue.length > 0) {
      const item = this.judgeQueue.shift()!;
      if (item.kind === 'whiteLady') {
        this.convertLastStone(item.player);
        continue;
      }
      if (item.kind === 'hunter') {
        this.pending = {
          player: item.player,
          kind: 'enemyStones',
          prompt: '猎人：选择要消除的对方棋子（最多 5 颗）',
          min: 0,
          max: 5,
          effect: 'judge-hunter',
          stage: 1,
          data: {},
        };
        return;
      }
      this.pending = {
        player: item.player,
        kind: 'cell',
        prompt: '炸弹人：选一个格子作为 5×5 区域中心',
        min: 1,
        max: 1,
        effect: 'judge-bomber',
        stage: 1,
        data: {},
      };
      return;
    }
    // 纯白之女转化后，如果转化出来的子让转化方连成十连，就进入新一轮判定
    if (this.judgeConvertedBy !== null && this.judgeConverted.length > 0) {
      const owner = this.judgeConvertedBy;
      const converted = [...this.judgeConverted];
      const set = new Set(converted.map((c) => keyOf(c.x, c.y)));
      const formed = this.board.winRuns(owner).some((r) => r.cells.some((c) => set.has(keyOf(c.x, c.y))));
      this.judgeConverted = [];
      this.judgeConvertedBy = null;
      if (formed) {
        // 这一轮转化出来的棋子，就算作新达成方“本回合落的子”
        this.lastTurnStones[owner] = converted;
        this.judgeCaster = null;
        this.openJudgeWindow(owner);
        return;
      }
    }
    const caster = this.judgeCaster;
    this.judgeCaster = null;
    if (caster !== null) this.finishJudgement(caster);
  }

  /** 炸弹人清场前，依次询问有守卫的一方要不要保护。 */
  private beginBomberGuard(data: { x: number; y: number; protected: Player[]; asked: Player[] }): void {
    const next = ([0, 1] as Player[]).find(
      (p) => !data.asked.includes(p) && this.hands[p].some((c) => c.defId === 'guard'),
    );
    if (next === undefined) {
      this.clearArea(data.x, data.y, data.protected);
      this.pumpJudge();
      return;
    }
    this.pending = {
      player: next,
      kind: 'guard',
      prompt: '炸弹人要清场：可以用守卫保住自己的棋子（不选直接确认 = 放弃）',
      min: 0,
      max: 1,
      effect: 'guard-bomber',
      stage: 1,
      data: { ...data },
    };
  }
  private clearArea(cx: number, cy: number, protectedPlayers: Player[]): void {
    const fromX = Math.max(0, cx - 2);
    const fromY = Math.max(0, cy - 2);
    let removed = 0;
    for (let y = fromY; y < fromY + 5 && y < this.board.size; y++) {
      for (let x = fromX; x < fromX + 5 && x < this.board.size; x++) {
        const owner = this.board.get(x, y);
        if (owner === null) continue;
        if (protectedPlayers.includes(owner)) continue;
        if (this.board.remove(x, y)) removed++;
      }
    }
    this.pushLog({ text: `炸弹人：5×5 区域清除 ${removed} 颗子`, kind: 'card' });
  }

  /** 纯白之女：把达成连线一方本回合落下的所有棋子变成自己的。 */
  private convertLastStone(player: Player): void {
    const caster = this.judgeCaster;
    if (caster === null) return;
    let n = 0;
    for (const c of this.lastTurnStones[caster]) {
      if (this.board.convert(c.x, c.y, player)) {
        n++;
        this.judgeConverted.push({ x: c.x, y: c.y });
      }
    }
    this.lastTurnStones[caster] = [];
    if (n > 0) this.judgeConvertedBy = player;
    this.pushLog({ text: `纯白之女：把 ${PLAYER_NAMES[caster]} 本回合的 ${n} 颗子变成自己的`, player, kind: 'card' });
  }

  private finishJudgement(p: Player): void {
    if (this.board.hasWinLine(p)) {
      const o = other(p);
      const fox = this.hands[o].some((c) => c.defId === 'foxSpirit');
      if (fox) {
        this.winner = o;
        this.phase = 'over';
        this.pushLog({ text: `咒狐：${PLAYER_NAMES[o]}反败为胜`, player: o, kind: 'win' });
        return;
      }
      this.winner = p;
      this.phase = 'over';
      this.pushLog({ text: `${PLAYER_NAMES[p]}达成十字连线，获胜`, player: p, kind: 'win' });
      return;
    }
    this.phase = 'placing';
    this.pushLog({ text: '十字连线被术牌阻止，对局继续', kind: 'card' });
    this.continueAfterTurn(p);
  }

  private continueAfterTurn(p: Player): void {
    if (this.board.isFull()) {
      this.winner = 'draw';
      this.phase = 'over';
      this.pushLog({ text: '棋盘落满，平局', kind: 'win' });
      return;
    }
    if (this.extraTurns[p] > 0) {
      this.extraTurns[p]--;
      this.pushLog({ text: `${PLAYER_NAMES[p]}获得额外回合`, player: p, kind: 'info' });
      this.beginTurn();
      return;
    }
    this.turnsPlayed++;
    this.round = Math.floor(this.turnsPlayed / 2) + 1;
    this.current = other(p);
    this.beginTurn();
  }

  // ---------- 选目标 ----------

  choose(sel: number[]): PlayResult {
    const pd = this.pending;
    if (!pd) return { ok: false, msg: '现在没有待选择的效果' };
    if (sel.length < pd.min || sel.length > pd.max) {
      return { ok: false, msg: `需要选择 ${pd.min === pd.max ? pd.min : `${pd.min}-${pd.max}`} 项` };
    }
    this.pending = null;
    const res = this.finishChoice(pd, sel);
    this.postAction();
    this.maybeAutoPlacing();
    return res;
  }

  private finishChoice(pd: Pending, sel: number[]): PlayResult {
    const p = pd.player;
    const o = other(p);
    switch (pd.effect) {
      case 'thief-steal': {
        const holder = pd.data.holder as Player;
        const stealer = other(holder);
        const chosen = sel[0];
        const i = this.hands[holder].findIndex((c) => c.uid === chosen);
        if (i < 0) return { ok: false, msg: '对方手里没有这张' };
        const [card] = this.hands[holder].splice(i, 1);
        if (card.thiefMark) {
          this.thiefHeld.delete(card.uid);
          card.thiefMark = false;
          this.thiefQueue.push(holder);
        }
        this.hands[stealer].push(card);
        this.knownBy[holder].add(card.uid);
        this.pushLog({ text: `盗贼惩罚：${PLAYER_NAMES[stealer]} 从对方手里偷走 ${cardName(card)}`, player: stealer, kind: 'card' });
        return { ok: true };
      }
      case 'witch': {
        const prot = (pd.data.protected as Player[] | undefined) ?? [];
        const coords = sel
          .map((k) => keyToCoord(k))
          .filter((c) => this.board.get(c.x, c.y) === o && !prot.includes(o));
        // 目标确定后，被消除的一方再决定要不要用守卫
        if (coords.length > 0 && this.hands[o].some((c) => c.defId === 'guard')) {
          this.pending = {
            player: o,
            kind: 'guard',
            prompt: '女巫要消除你的棋子：可以用守卫保护（不选直接确认 = 放弃）',
            min: 0,
            max: 1,
            effect: 'guard-witch',
            stage: 1,
            data: { coords: coords.map((c) => c.y * 16 + c.x) },
          };
          return { ok: true };
        }
        let n = 0;
        for (const c of coords) {
          if (this.board.remove(c.x, c.y)) n++;
        }
        if (prot.includes(o)) this.pushLog({ text: '守卫保护了这些棋子，女巫没有消掉', player: o, kind: 'card' });
        this.pushLog({ text: `女巫：消除对方 ${n} 子`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'guard-witch': {
        const victim = pd.player;
        const caster = other(victim);
        const coords = (pd.data.coords as number[]).map((k) => keyToCoord(k));
        let guarded = false;
        if (sel.length > 0) {
          const gi = this.hands[victim].findIndex((c) => c.uid === sel[0]);
          if (gi >= 0) {
            const [g] = this.hands[victim].splice(gi, 1);
            this.usedUids.add(g.uid);
            this.discard.push(g);
            guarded = true;
            const got = this.draw(victim, 1);
            this.pushLog({ text: `守卫：挡住女巫的消除，摸 ${got} 张牌`, player: victim, kind: 'card' });
          }
        }
        let n = 0;
        if (!guarded) {
          for (const c of coords) {
            if (this.board.remove(c.x, c.y)) n++;
          }
        }
        this.pushLog({ text: `女巫：消除对方 ${n} 子`, player: caster, kind: 'card' });
        return { ok: true };
      }
      case 'whiteWolfKing-own': {
        let n = 0;
        for (const k of sel) {
          const c = keyToCoord(k);
          if (this.board.get(c.x, c.y) === p && this.board.remove(c.x, c.y)) n++;
        }
        this.pushLog({ text: `白狼王：消除自己 ${n} 子`, player: p, kind: 'card' });
        this.pending = {
          player: p,
          kind: 'enemyStones',
          prompt: '选择要消除的对方棋子（最多 5 颗）',
          min: 0,
          max: 5,
          effect: 'whiteWolfKing-enemy',
          stage: 2,
          data: { protected: pd.data.protected ?? [] },
        };
        return { ok: true };
      }
      case 'whiteWolfKing-enemy': {
        const prot = (pd.data.protected as Player[] | undefined) ?? [];
        const coords = sel
          .map((k) => keyToCoord(k))
          .filter((c) => this.board.get(c.x, c.y) === o && !prot.includes(o));
        if (coords.length > 0 && this.hands[o].some((c) => c.defId === 'guard')) {
          this.pending = {
            player: o,
            kind: 'guard',
            prompt: '白狼王要消除你的棋子：可以用守卫保护（不选直接确认 = 放弃）',
            min: 0,
            max: 1,
            effect: 'guard-whiteWolf',
            stage: 1,
            data: { coords: coords.map((c) => c.y * 16 + c.x) },
          };
          return { ok: true };
        }
        let n = 0;
        for (const c of coords) {
          if (this.board.remove(c.x, c.y)) n++;
        }
        this.pushLog({ text: `白狼王：消除对方 ${n} 子`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'guard-whiteWolf': {
        const victim = pd.player;
        const caster = other(victim);
        const coords = (pd.data.coords as number[]).map((k) => keyToCoord(k));
        let guarded = false;
        if (sel.length > 0) {
          const gi = this.hands[victim].findIndex((c) => c.uid === sel[0]);
          if (gi >= 0) {
            const [g] = this.hands[victim].splice(gi, 1);
            this.usedUids.add(g.uid);
            this.discard.push(g);
            guarded = true;
            const got = this.draw(victim, 1);
            this.pushLog({ text: `守卫：挡住白狼王的消除，摸 ${got} 张牌`, player: victim, kind: 'card' });
          }
        }
        let n = 0;
        if (!guarded) {
          for (const c of coords) {
            if (this.board.remove(c.x, c.y)) n++;
          }
        }
        this.pushLog({ text: `白狼王：消除对方 ${n} 子`, player: caster, kind: 'card' });
        return { ok: true };
      }
      case 'wolfBeauty': {
        const uid = sel[0];
        const card = this.hands[o].find((c) => c.uid === uid);
        if (!card) return { ok: false, msg: '对方手牌没有这张' };
        const def = CARD_BY_ID[card.defId];
        this.revealCard(o, card);
        if (!this.hands[o].some((c) => c.uid === uid)) return { ok: true };
        if (def.category === 'yi' || def.category === 'tan') {
          this.forcedCard[o] = uid;
          this.pushLog({ text: `对方下回合只能出 ${def.name}`, player: p, kind: 'card' });
        } else {
          const i = this.hands[o].findIndex((c) => c.uid === uid);
          this.hands[o].splice(i, 1);
          this.discard.push(card);
          this.pushLog({ text: `对方这张不是义/贪，丢弃`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'wildChild': {
        const uid = sel[0];
        const card = this.hands[o].find((c) => c.uid === uid);
        if (!card) return { ok: false, msg: '对方手牌没有这张' };
        const def = CARD_BY_ID[card.defId];
        this.revealCard(o, card);
        if (!this.hands[o].some((c) => c.uid === uid)) {
          const got = this.draw(p, 2);
          this.pushLog({ text: `老流氓触发，野孩子改为摸 ${got} 张牌`, player: p, kind: 'card' });
          return { ok: true };
        }
        this.pushLog({ text: `野孩子：展示对方 ${def.name}`, player: p, kind: 'card' });
        if (def.category === 'tan') {
          this.extraPlacement += 4;
          this.pushLog({ text: '是贪牌，额外落 4 子', player: p, kind: 'card' });
        } else {
          const got = this.draw(p, 2);
          this.pushLog({ text: `不是贪牌，摸 ${got} 张牌`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'miracleMerchant-gain': {
        const uid = sel[0];
        const i = this.hands[o].findIndex((c) => c.uid === uid);
        if (i < 0) return { ok: false, msg: '对方手牌没有这张' };
        const [card] = this.hands[o].splice(i, 1);
        this.hands[p].push(card);
        this.knownBy[o].add(card.uid);
        this.pushLog({ text: `奇迹商人：获得对方 ${cardName(card)}`, player: p, kind: 'card' });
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
        this.knownBy[p].add(card.uid);
        const gained = pd.data.gained as number;
        if (card.uid !== gained) {
          const got = this.draw(p, 1);
          this.pushLog({ text: `奇迹商人：还牌不同，摸 ${got} 张牌`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'thief': {
        let n = 0;
        for (const uid of sel) {
          const i = this.hands[o].findIndex((c) => c.uid === uid);
          if (i >= 0) {
            const [card] = this.hands[o].splice(i, 1);
            // 对方手里的「盗」标记牌被偷走：算作对方不因使用失去，连锁触发一次偷牌
            if (card.thiefMark) {
              this.thiefHeld.delete(card.uid);
              card.thiefMark = false;
              this.thiefQueue.push(o);
            }
            this.hands[p].push(card);
            card.thiefMark = true;
            this.thiefHeld.set(card.uid, { holder: p, card });
            this.knownBy[o].add(card.uid);
            this.pushLog({ text: `盗贼：获得 ${cardName(card)}`, player: p, kind: 'card' });
            n++;
          }
        }
        if (n > 0) this.checkCommoner(p);
        return { ok: true };
      }
      case 'crow-discard': {
        const chosen = sel[0];
        const i = this.hands[p].findIndex((c) => c.uid === chosen);
        if (i < 0) return { ok: false, msg: '手牌里没有这张' };
        const [card] = this.hands[p].splice(i, 1);
        this.discard.push(card);
        this.crowTax[p] = Math.max(0, this.crowTax[p] - 1);
        this.pushLog({ text: `乌鸦诅咒：弃置 ${cardName(card)}`, player: p, kind: 'card' });
        return this.playCard(Number(pd.data.uid), true);
      }
      case 'crow-respond': {
        const chosen = sel[0];
        const i = this.hands[p].findIndex((c) => c.uid === chosen);
        if (i < 0) return { ok: false, msg: '手牌里没有这张' };
        const [card] = this.hands[p].splice(i, 1);
        this.discard.push(card);
        this.crowTax[p] = Math.max(0, this.crowTax[p] - 1);
        this.pushLog({ text: `乌鸦诅咒：弃置 ${cardName(card)}`, player: p, kind: 'card' });
        return this.respond(Number(pd.data.uid), true);
      }
      case 'trim-hand': {
        const winLine = pd.data.winLine === true;
        const names: string[] = [];
        for (const uid of sel) {
          const i = this.hands[p].findIndex((c) => c.uid === uid);
          if (i < 0) continue;
          const [card] = this.hands[p].splice(i, 1);
          this.discard.push(card);
          names.push(cardName(card));
        }
        if (names.length === 0) return { ok: false, msg: '请选择要弃掉的牌' };
        this.pushLog({ text: `手牌超过 ${HAND_LIMIT} 张：弃掉 ${names.join('、')}`, player: p, kind: 'card' });
        const excess = this.hands[p].length - HAND_LIMIT;
        if (excess > 0) {
          // 还没弃够，继续让玩家选
          this.pending = {
            player: p,
            kind: 'ownCards',
            prompt: `手牌超过 ${HAND_LIMIT} 张，再选择 ${excess} 张弃掉`,
            min: 1,
            max: excess,
            effect: 'trim-hand',
            stage: 1,
            data: { winLine },
          };
          return { ok: true };
        }
        this.finishSettle(p, winLine);
        return { ok: true };
      }
      case 'judge-hunter': {
        const hunter = p;
        const victim = other(hunter);
        const coords = sel
          .map((k) => keyToCoord(k))
          .filter((c) => this.board.get(c.x, c.y) === victim);
        // 选完目标后，被消除的一方再决定要不要用守卫
        if (coords.length > 0 && this.hands[victim].some((c) => c.defId === 'guard')) {
          this.pending = {
            player: victim,
            kind: 'guard',
            prompt: '猎人要消除你的棋子：可以用守卫保护（不选直接确认 = 放弃）',
            min: 0,
            max: 1,
            effect: 'guard-hunter',
            stage: 1,
            data: { coords: coords.map((c) => c.y * 16 + c.x) },
          };
          return { ok: true };
        }
        let n = 0;
        for (const c of coords) {
          if (this.board.remove(c.x, c.y)) n++;
        }
        this.pushLog({ text: `猎人：消除对方 ${n} 子`, player: hunter, kind: 'card' });
        this.pumpJudge();
        return { ok: true };
      }
      case 'guard-hunter': {
        const victim = pd.player;
        const hunter = other(victim);
        const coords = (pd.data.coords as number[]).map((k) => keyToCoord(k));
        let guarded = false;
        if (sel.length > 0) {
          const gi = this.hands[victim].findIndex((c) => c.uid === sel[0]);
          if (gi >= 0) {
            const [g] = this.hands[victim].splice(gi, 1);
            this.usedUids.add(g.uid);
            this.discard.push(g);
            guarded = true;
            const got = this.draw(victim, 1);
            this.pushLog({ text: `守卫：挡住猎人的消除，摸 ${got} 张牌`, player: victim, kind: 'card' });
          }
        }
        let n = 0;
        if (!guarded) {
          for (const c of coords) {
            if (this.board.remove(c.x, c.y)) n++;
          }
        }
        this.pushLog({ text: `猎人：消除对方 ${n} 子`, player: hunter, kind: 'card' });
        this.pumpJudge();
        return { ok: true };
      }
      case 'judge-bomber': {
        const c = keyToCoord(sel[0]);
        this.beginBomberGuard({ x: c.x, y: c.y, protected: [...this.judgeProtected], asked: [] });
        return { ok: true };
      }
      case 'guard-bomber': {
        const data = pd.data as { x: number; y: number; protected: Player[]; asked: Player[] };
        if (sel.length > 0) {
          const gi = this.hands[p].findIndex((g) => g.uid === sel[0]);
          if (gi >= 0) {
            const [g] = this.hands[p].splice(gi, 1);
            this.usedUids.add(g.uid);
            this.discard.push(g);
            data.protected = [...new Set([...data.protected, p])];
            const got = this.draw(p, 1);
            this.pushLog({ text: `守卫：保护自己的棋子，摸 ${got} 张牌`, player: p, kind: 'card' });
          }
        }
        data.asked = [...data.asked, p];
        this.beginBomberGuard(data);
        return { ok: true };
      }
      default:
        return { ok: false, msg: '未知的选择' };
    }
  }

  // ---------- 卡牌效果 ----------

  /** 展示一张手牌：老流氓被展示时保留此牌并摸 2。 */
  private revealCard(target: Player, card: CardInstance): void {
    this.pushLog({ text: `展示 ${PLAYER_NAMES[target]} 的 ${cardName(card)}`, kind: 'card' });
    this.knownBy[other(target)].add(card.uid);
    if (card.defId !== 'oldRogue') return;
    const got = this.draw(target, 2);
    this.pushLog({ text: `老流氓被展示：保留此牌并摸 ${got} 张牌`, player: target, kind: 'card' });
  }

  private applyCard(id: string, p: Player, flags: { protectedPlayers?: Player[] } = {}): PlayResult {
    const o = other(p);
    switch (id) {
      case 'werewolf':
        this.extraPlacement += 1;
        return { ok: true };
      case 'wolfKing':
        this.extraPlacement += 4;
        return { ok: true };
      case 'wolfWitch':
        // 当前回合立即 +1 子，之后两个回合继续 +1
        this.extraPlacement += 1;
        this.wolfWitchTurns[p] = 2;
        this.log.push({ text: '狼巫：本回合立即额外落 1 子，之后两回合继续', player: p, kind: 'card' });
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
        this.pushLog({ text: '魔术师：交换双方手牌', player: p, kind: 'card' });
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
          this.pushLog({ text: `猎魔人：对方没有贪牌，自己弃掉 ${own.length} 张贪牌`, player: p, kind: 'card' });
        } else {
          this.pushLog({ text: `猎魔人：对方弃掉 ${tan.length} 张贪牌`, player: p, kind: 'card' });
        }
        return { ok: true };
      }
      case 'timeWolf': {
        const got = this.draw(p, 1);
        this.extraCards += 2;
        this.pushLog({ text: `蚀时狼妃：摸 ${got} 张牌，本回合还能再用 2 张牌`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'seer': {
        // 先记录“有没有贪牌/咒狐”，再处理咒狐，否则丢掉咒狐后会误判成免费
        const hasTan = this.hands[o].some((c) => CARD_BY_ID[c.defId].category === 'tan');
        const hasFox = this.hands[o].some((c) => c.defId === 'foxSpirit');
        const revealed = [...this.hands[o]];
        for (const card of revealed) this.revealCard(o, card);
        const foxes = this.hands[o].filter((c) => c.defId === 'foxSpirit');
        for (const f of foxes) {
          const i = this.hands[o].findIndex((c) => c.uid === f.uid);
          if (i >= 0) {
            this.hands[o].splice(i, 1);
            this.discard.push(f);
          }
        }
        if (foxes.length) this.pushLog({ text: '预言家：咒狐被展示，进入弃牌堆', player: p, kind: 'card' });
        const names = this.hands[o].map((c) => cardName(c)).join('、') || '空';
        this.pushLog({ text: `预言家：对方手牌 ${names}`, player: p, kind: 'card' });
        if (!hasTan && !hasFox) {
          this.pushLog({ text: '预言家：对方没有贪牌也没有咒狐，本次不占出牌次数', player: p, kind: 'card' });
          return { ok: true, free: true };
        }
        return { ok: true };
      }
      case 'knight':
        this.knightDebuff[o] = 1;
        this.pushLog({ text: '骑士：对方下回合出贪牌会被无效', player: p, kind: 'card' });
        return { ok: true };
      case 'crow':
        this.crowTax[o] = 2;
        this.pushLog({ text: '乌鸦：对方接下来两次出牌要先弃一张', player: p, kind: 'card' });
        return { ok: true };
      case 'secretAdmirer': {
        let n = 0;
        for (const c of this.lastTurnStones[o]) {
          if (this.board.convert(c.x, c.y, p)) n++;
        }
        this.lastTurnStones[o] = [];
        this.pushLog({ text: `暗恋者：把对方上回合的 ${n} 颗子变成自己的`, player: p, kind: 'card' });
        return { ok: true };
      }
      case 'wildChild':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '野孩子：盲选对方一张手牌展示',
          min: 1,
          max: 1,
          effect: 'wildChild',
          stage: 1,
          data: {},
          hidden: true,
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
          data: { protected: flags.protectedPlayers ?? [] },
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
          data: { protected: flags.protectedPlayers ?? [] },
        };
        return { ok: true };
      case 'wolfBeauty':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '狼美人：盲选对方一张手牌展示',
          min: 1,
          max: 1,
          effect: 'wolfBeauty',
          stage: 1,
          data: {},
          hidden: true,
        };
        return { ok: true };
      case 'miracleMerchant':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '奇迹商人：盲选获得对方一张手牌',
          min: 1,
          max: 1,
          effect: 'miracleMerchant-gain',
          stage: 1,
          data: {},
          hidden: true,
        };
        return { ok: true };
      case 'thief':
        this.pending = {
          player: p,
          kind: 'enemyCards',
          prompt: '盗贼：盲选获得对方两张手牌',
          min: Math.min(2, this.hands[o].length),
          max: Math.min(2, this.hands[o].length),
          effect: 'thief',
          stage: 1,
          data: {},
          hidden: true,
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
        this.pushLog({ text: from === 'discard' ? '弃牌堆是空的，无事发生' : '牌堆是空的，无事发生', player: p, kind: 'card' });
        return;
      }
      const idx = Math.floor(this.rng() * src.length);
      const [card] = src.splice(idx, 1);
      const def = CARD_BY_ID[card.defId];
      this.pushLog({ text: `随机使用 ${def.name}`, player: p, kind: 'card' });
      if (def.timing !== 'prePlace') {
        this.hands[p].push(card);
        this.pushLog({ text: `${def.name} 不能主动使用，加入手牌`, player: p, kind: 'card' });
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
    this.pushLog({
      text: `${PLAYER_NAMES[this.current]}落子阶段，需落 ${this.stonesLeft} 子`,
      player: this.current,
    });
  }

  /** 动作和额外额度都用完后，自动进入落子，省掉一次点击。 */
  private maybeAutoPlacing(): void {
    if (this.phase !== 'play' || this.winner !== null) return;
    if (this.pending || this.window) return;
    if (!this.playedAny) return;
    if (this.actionsLeft > 0) return;
    if (this.extraCards > 0) return;
    this.enterPlacing();
  }

  canPlace(x: number, y: number): boolean {
    return this.phase === 'placing' && !this.pending && this.stonesLeft > 0 && this.board.isEmpty(x, y);
  }

  /** 每次操作结算完后，检查盗贼标记牌是否“不因使用”离开手牌。 */
  private postAction(): void {
    this.checkThiefLosses();
    this.pumpThief();
  }

  private checkThiefLosses(): void {
    for (const [uid, info] of [...this.thiefHeld]) {
      if (this.hands[info.holder].some((c) => c.uid === uid)) continue;
      this.thiefHeld.delete(uid);
      info.card.thiefMark = false;
      if (this.usedUids.has(uid)) continue;
      this.thiefQueue.push(info.holder);
    }
  }

  private pumpThief(): void {
    while (this.thiefQueue.length > 0 && !this.pending && !this.window && this.phase !== 'over') {
      const holder = this.thiefQueue.shift()!;
      const stealer = other(holder);
      if (this.hands[holder].length === 0) {
        this.pushLog({ text: '盗贼标记牌离手，但对方没牌可偷', player: stealer, kind: 'card' });
        continue;
      }
      this.pending = {
        player: stealer,
        kind: 'enemyCards',
        prompt: '盗贼标记牌离开手牌：盲选偷对方 1 张牌',
        min: 1,
        max: 1,
        effect: 'thief-steal',
        stage: 1,
        data: { holder },
        hidden: true,
      };
      return;
    }
  }

  place(x: number, y: number): boolean {
    if (!this.canPlace(x, y)) return false;
    this.board.place(x, y, this.current);
    this.lastPlacement = { x, y };
    this.currentTurnStones.push({ x, y });
    this.stonesLeft--;
    if (this.stonesLeft === 0) this.settleTurn();
    this.postAction();
    return true;
  }

  private settleTurn(): void {
    const p = this.current;
    this.lastTurnStones[p] = this.currentTurnStones;
    this.currentTurnStones = [];

    // 骑士：对方这回合没出贪牌，则摸 2
    if (this.knightActive[p]) {
      if (!this.playedTanThisTurn) {
        const got = this.draw(other(p), 2);
        this.pushLog({ text: `骑士：对方没出贪牌，摸 ${got} 张牌`, player: other(p), kind: 'card' });
      }
      this.knightDebuff[p] = 0;
      this.knightActive[p] = false;
    }
    if (this.forcedCard[p] !== null) this.forcedCard[p] = null;

    // 只有本回合新落的子参与连成十连，才算“达成十字连线”，避免旧线反复触发判定
    const fresh = new Set(this.lastTurnStones[p].map((c) => keyOf(c.x, c.y)));
    const winLine = this.board.winRuns(p).some((r) => r.cells.some((c) => fresh.has(keyOf(c.x, c.y))));
    const bonus = this.scorer.settle(this.board, p);
    if (bonus > 0) {
      const got = this.draw(p, bonus);
      this.pushLog({ text: `达成 ${bonus} 条五子连线，摸 ${got} 张牌`, player: p, kind: 'card' });
    }

    // 手牌超上限时由玩家自己选要弃哪些牌
    const excess = this.hands[p].length - HAND_LIMIT;
    if (excess > 0) {
      this.pending = {
        player: p,
        kind: 'ownCards',
        prompt: `手牌超过 ${HAND_LIMIT} 张，请选择 ${excess} 张弃掉`,
        min: 1,
        max: excess,
        effect: 'trim-hand',
        stage: 1,
        data: { winLine },
      };
      return;
    }

    this.finishSettle(p, winLine);
  }

  /** 回合结算的后半段：胜负、额外回合、换手。 */
  private finishSettle(p: Player, winLine: boolean): void {
    if (winLine) {
      this.openJudgeWindow(p);
      return;
    }

    this.continueAfterTurn(p);
  }

  // ---------- 查询 ----------

  emptyCells(): Coord[] {
    return this.board.emptyCells();
  }

  /** 对手手里被这个玩家看到过的牌（展示或从其手中被拿走）。 */
  knownCards(viewer: Player): CardInstance[] {
    return this.hands[other(viewer)].filter((c) => this.knownBy[viewer].has(c.uid));
  }

  optionCoords(kind: PendingKind, player: Player): Coord[] {
    if (kind === 'enemyStones') return this.board.stonesOf(other(player));
    if (kind === 'ownStones') return this.board.stonesOf(player);
    if (kind === 'cell') {
      const out: Coord[] = [];
      for (let y = 0; y < this.board.size; y++) {
        for (let x = 0; x < this.board.size; x++) out.push({ x, y });
      }
      return out;
    }
    return [];
  }

  optionCards(kind: PendingKind, player: Player): CardInstance[] {
    if (kind === 'enemyCards') return this.hands[other(player)];
    if (kind === 'ownCards') return this.hands[player];
    if (kind === 'guard') return this.hands[player].filter((c) => c.defId === 'guard');
    return [];
  }
}
