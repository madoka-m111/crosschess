/** 服务端与浏览器房主共用的对局快照格式。 */

import type { Game, PendingKind, Phase, WindowKind } from './game.ts';
import type { Player } from './board.ts';
import { CARD_BY_ID, cardName } from './cards.ts';

export type Side = Player;
export type Category = 'shu' | 'yi' | 'tan';

export interface PendingView {
  kind: PendingKind;
  prompt: string;
  min: number;
  max: number;
  /** 效果名，例如 trim-hand / crow-discard / crow-respond。 */
  effect?: string;
  you: boolean;
  hidden: boolean;
  stones: { x: number; y: number }[];
  cards: { uid: number; id: string; n: string; c: Category }[];
}

export interface HandCard {
  uid: number;
  /** 卡牌定义 id，用来找卡面图片。 */
  id: string;
  n: string;
  c: Category;
  /** 现在能不能打出这张牌。 */
  ok: boolean;
  /** 是不是盗贼偷来的牌（左上角显示「盗」）。 */
  thief?: boolean;
}

export interface WindowView {
  kind: WindowKind;
  prompt: string;
  you: boolean;
  options: { uid: number; n: string; c: Category }[];
}

export interface Snapshot {
  t: 'state';
  code: string;
  side: Side;
  size: number;
  board: (Side | null)[];
  phase: Phase;
  /** 双方还没到齐，等待开局。 */
  waiting: boolean;
  /** 开局时间戳，用来识别“新开的一局”。 */
  startedAt: number;
  current: Side;
  round: number;
  stonesLeft: number;
  base: number;
  playBudget: number;
  playedAny: boolean;
  canDraw: boolean;
  canEnd: boolean;
  winner: Side | 'draw' | null;
  last: { x: number; y: number } | null;
  log: { text: string; player?: Side; kind?: string }[];
  you: HandCard[];
  oppCount: number;
  /** 牌堆剩余张数。 */
  deckCount: number;
  /** 弃牌堆张数。 */
  discardCount: number;
  /** 平民触发的特效信号。 */
  pulse: { seq: number; player: Side } | null;
  /** 对手手里已经亮明身份的牌（展示过、或从你手里被拿走）。 */
  known: { uid: number; id: string; n: string; c: Category }[];
  oppConnected: boolean;
  /** 本玩家的座位令牌，断线重连用。 */
  token?: string;
  /** 是否是房主（房主掉线后会转给留下的人）。 */
  isHost?: boolean;
  pending: PendingView | null;
  window: WindowView | null;
}

export function buildSnapshot(game: Game, side: Side, code: string, oppConnected: boolean): Snapshot {
  const board: (Side | null)[] = [];
  for (let y = 0; y < game.board.size; y++) {
    for (let x = 0; x < game.board.size; x++) board.push(game.board.get(x, y));
  }
  const mine = side === game.current;
  const pd = game.pending;
  const pending: PendingView | null = pd
    ? {
        kind: pd.kind,
        prompt: pd.prompt,
        min: pd.min,
        max: pd.max,
        effect: pd.effect,
        you: pd.player === side,
        hidden: pd.hidden === true,
        stones: pd.player === side ? game.optionCoords(pd.kind, pd.player) : [],
        cards:
          pd.player === side
            ? game
                .optionCards(pd.kind, pd.player)
                .filter((c) => !(pd.exclude ?? []).includes(c.uid))
                .map((c) => ({
                uid: c.uid,
                id: pd.hidden ? '' : c.defId,
                n: pd.hidden ? '?' : cardName(c),
                c: pd.hidden ? ('shu' as Category) : (CARD_BY_ID[c.defId]?.category ?? 'shu'),
              }))
            : [],
      }
    : null;
  const w = game.window;
  const windowView: WindowView | null = w
    ? {
        kind: w.kind,
        prompt: w.prompt,
        you: w.priority === side,
        options:
          w.priority === side
            ? game.reactionCards(side).map((c) => ({
                uid: c.uid,
                n: cardName(c),
                c: CARD_BY_ID[c.defId]?.category ?? 'shu',
              }))
            : [],
      }
    : null;
  return {
    t: 'state',
    code,
    side,
    size: game.board.size,
    board,
    phase: game.phase,
    waiting: !game.started,
    startedAt: game.startedAt,
    current: game.current,
    round: game.round,
    stonesLeft: game.stonesLeft,
    base: game.basePlacement(),
    playBudget: mine ? game.playBudget : 0,
    playedAny: mine ? game.playedAny : false,
    canDraw: mine && game.canDraw(),
    canEnd: mine && game.canEndPlay(),
    winner: game.winner,
    last: game.lastPlacement,
    log: game.log
      .filter((e) => (e.round ?? 1) >= Math.max(1, game.round - 19))
      .slice(-200)
      .map((e) => ({ text: e.text, player: e.player, kind: e.kind })),
    you: game.hands[side].map((c) => ({
      uid: c.uid,
      id: c.defId,
      n: cardName(c),
      c: CARD_BY_ID[c.defId]?.category ?? 'shu',
      ok: mine && game.canPlay(c.uid),
      thief: c.thiefMark === true,
    })),
    oppCount: game.hands[side === 0 ? 1 : 0].length,
    deckCount: game.deck.length,
    discardCount: game.discard.length,
    pulse: game.pulseSeq > 0 && game.pulsePlayer !== null ? { seq: game.pulseSeq, player: game.pulsePlayer } : null,
    known: game.knownCards(side).map((c) => ({
      uid: c.uid,
      id: c.defId,
      n: cardName(c),
      c: CARD_BY_ID[c.defId]?.category ?? 'shu',
    })),
    oppConnected,
    pending,
    window: windowView,
  };
}
