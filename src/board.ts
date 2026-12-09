/** 棋盘与连线判定：狼人杀十子棋的核心几何逻辑。 */

export const SIZE = 15;
/** 十字连线（胜利线）长度。 */
export const WIN_LINE = 10;
/** 五连奖励的触发长度。 */
export const BONUS_LINE = 5;

export type Player = 0 | 1;

export const other = (p: Player): Player => (p === 0 ? 1 : 0);

export const PLAYER_NAMES: Record<Player, string> = { 0: '黑方', 1: '白方' };

export interface Coord {
  x: number;
  y: number;
}

/** 一条极大同色连续线段。 */
export interface Run {
  /** 方向索引：0 横、1 竖、2 ↘、3 ↗。 */
  axis: number;
  cells: Coord[];
}

export const AXES: ReadonlyArray<readonly [number, number]> = [
  [1, 0], // 横
  [0, 1], // 竖
  [1, 1], // ↘
  [1, -1], // ↗
];

export const AXIS_NAMES = ['横', '竖', '↘', '↗'] as const;

export const keyOf = (x: number, y: number): string => `${x},${y}`;

export class Board {
  readonly size = SIZE;
  private readonly cells: (Player | null)[][];

  constructor() {
    this.cells = Array.from({ length: SIZE }, () => Array<Player | null>(SIZE).fill(null));
  }

  inBounds(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.size && y < this.size;
  }

  get(x: number, y: number): Player | null {
    return this.inBounds(x, y) ? this.cells[y][x] : null;
  }

  isEmpty(x: number, y: number): boolean {
    return this.inBounds(x, y) && this.cells[y][x] === null;
  }

  /** 落子；占用或越界返回 false。 */
  place(x: number, y: number, p: Player): boolean {
    if (!this.isEmpty(x, y)) return false;
    this.cells[y][x] = p;
    return true;
  }

  /** 移除棋子；返回是否真的移除了。 */
  remove(x: number, y: number): boolean {
    if (!this.inBounds(x, y) || this.cells[y][x] === null) return false;
    this.cells[y][x] = null;
    return true;
  }

  /** 转化归属（不检查原来是谁的）。 */
  convert(x: number, y: number, p: Player): boolean {
    if (!this.inBounds(x, y) || this.cells[y][x] === null) return false;
    this.cells[y][x] = p;
    return true;
  }

  isFull(): boolean {
    return this.cells.every((row) => row.every((c) => c !== null));
  }

  countStones(p: Player): number {
    let n = 0;
    for (const row of this.cells) for (const c of row) if (c === p) n++;
    return n;
  }

  emptyCells(): Coord[] {
    const out: Coord[] = [];
    for (let y = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++) if (this.cells[y][x] === null) out.push({ x, y });
    return out;
  }

  stonesOf(p: Player): Coord[] {
    const out: Coord[] = [];
    for (let y = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++) if (this.cells[y][x] === p) out.push({ x, y });
    return out;
  }

  clone(): Board {
    const b = new Board();
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) b.cells[y][x] = this.cells[y][x];
    return b;
  }

  /** 所有长度 ≥ minLen 的极大线段。 */
  runsOf(p: Player, minLen = 1): Run[] {
    const out: Run[] = [];
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (this.cells[y][x] !== p) continue;
        for (let a = 0; a < AXES.length; a++) {
          const [dx, dy] = AXES[a];
          // 只从线段起点开始扫描，避免重复
          if (this.get(x - dx, y - dy) === p) continue;
          const cells: Coord[] = [];
          let cx = x;
          let cy = y;
          while (this.get(cx, cy) === p) {
            cells.push({ x: cx, y: cy });
            cx += dx;
            cy += dy;
          }
          if (cells.length >= minLen) out.push({ axis: a, cells });
        }
      }
    }
    return out;
  }

  /** 经过 (x,y) 且包含该点的线段（长度 ≥ minLen）。 */
  runsThrough(x: number, y: number, minLen = 1): Run[] {
    const p = this.get(x, y);
    if (p === null) return [];
    return this.runsOf(p, minLen).filter((r) => r.cells.some((c) => c.x === x && c.y === y));
  }

  /** 是否达成十字连线（长度 ≥ WIN_LINE）。 */
  hasWinLine(p: Player): boolean {
    return this.runsOf(p, WIN_LINE).length > 0;
  }

  /** 当前所有达到十字连线长度的连续段。 */
  winRuns(p: Player): Run[] {
    return this.runsOf(p, WIN_LINE);
  }
}

export function isSubset(inner: Run, outer: Run): boolean {
  if (inner.axis !== outer.axis) return false;
  if (inner.cells.length > outer.cells.length) return false;
  const set = new Set(outer.cells.map((c) => keyOf(c.x, c.y)));
  return inner.cells.every((c) => set.has(keyOf(c.x, c.y)));
}

/**
 * 五连奖励计分器。
 *
 * 规则（RULES.md §5）：一条同色连续线在长度首次达到 5 时计 1 次；
 * 此后沿同一条线继续延长不再重复计数；不同方向各自计数；
 * 达到十字连线长度的那条线不计奖励。
 */
export class LineScorer {
  private scored: [Run[], Run[]] = [[], []];

  reset(player?: Player): void {
    if (player === undefined) this.scored = [[], []];
    else this.scored[player] = [];
  }

  /** 结算 player 当前棋盘上的五连奖励，返回本次新摸牌数。 */
  settle(board: Board, player: Player): number {
    let gained = 0;
    for (const run of board.runsOf(player, BONUS_LINE)) {
      const prev = this.scored[player].find((s) => isSubset(s, run));
      if (prev) {
        // 这条线已经计过分，只是变长了：不重复计数
        prev.cells = run.cells;
        continue;
      }
      this.scored[player].push(run);
      if (run.cells.length >= WIN_LINE) continue; // 十字连线不计五连奖励
      gained++;
    }
    return gained;
  }
}
