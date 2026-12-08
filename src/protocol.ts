/** 服务端与浏览器房主共用的对局快照格式。 */

import type { Game } from './game.ts';
import type { Player } from './board.ts';
import { CARD_BY_ID, cardName } from './cards.ts';

export type Side = Player;
export type Category = 'shu' | 'yi' | 'tan';

export interface Snapshot {
  t: 'state';
  code: string;
  side: Side;
  size: number;
  board: (Side | null)[];
  current: Side;
  round: number;
  stonesLeft: number;
  base: number;
  phase: 'placing' | 'over' | 'turnStart';
  winner: Side | 'draw' | null;
  last: { x: number; y: number } | null;
  log: { text: string; player?: Side; kind?: string }[];
  you: { n: string; c: Category }[];
  oppCount: number;
  oppConnected: boolean;
}

export function buildSnapshot(game: Game, side: Side, code: string, oppConnected: boolean): Snapshot {
  const board: (Side | null)[] = [];
  for (let y = 0; y < game.board.size; y++) {
    for (let x = 0; x < game.board.size; x++) board.push(game.board.get(x, y));
  }
  return {
    t: 'state',
    code,
    side,
    size: game.board.size,
    board,
    current: game.current,
    round: game.round,
    stonesLeft: game.stonesLeft,
    base: game.basePlacement(),
    phase: game.phase,
    winner: game.winner,
    last: game.lastPlacement,
    log: game.log.slice(-60).map((e) => ({ text: e.text, player: e.player, kind: e.kind })),
    you: game.hands[side].map((c) => ({ n: cardName(c), c: CARD_BY_ID[c.defId]?.category ?? 'shu' })),
    oppCount: game.hands[side === 0 ? 1 : 0].length,
    oppConnected,
  };
}
