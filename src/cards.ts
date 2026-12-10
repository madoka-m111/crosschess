/** 32 种卡牌的数据表（合计 70 张）。数值来自《工作簿1.xlsx》。 */

export type Category = 'shu' | 'yi' | 'tan'; // 术 / 义 / 贪

export const CATEGORY_NAMES: Record<Category, string> = { shu: '术', yi: '义', tan: '贪' };

/** 出牌时机。prePlace = 落子前主动使用；reaction = 只能响应；auto = 触发式。 */
export type Timing = 'prePlace' | 'reaction' | 'auto';

export interface CardDef {
  id: string;
  name: string;
  category: Category;
  copies: number;
  timing: Timing;
  text: string;
}

export const CARDS: readonly CardDef[] = [
  { id: 'commoner', name: '平民', category: 'shu', copies: 6, timing: 'auto', text: '手牌中平民达到 2 张时，立即弃 2 张平民牌并摸 3 张牌；不占落子前出牌次数。' },
  { id: 'oldRogue', name: '老流氓', category: 'shu', copies: 2, timing: 'auto', text: '①手里同时有平民和老流氓时，老流氓当作平民，两张一起弃掉并摸 3 张牌（强制）；②此牌被对方展示时，持有者摸 2 张牌，此牌保留。' },
  { id: 'seer', name: '预言家', category: 'yi', copies: 2, timing: 'prePlace', text: '展示对方手中所有牌；若对方没有贪牌且没有咒狐，本次使用不计入出牌次数。' },
  { id: 'witch', name: '女巫', category: 'yi', copies: 2, timing: 'prePlace', text: '消除对方至多 2 颗子。' },
  { id: 'guard', name: '守卫', category: 'shu', copies: 2, timing: 'reaction', text: '自身棋子将被消除时，抵消本次消除中己方棋子的部分并摸 1 张牌。' },
  { id: 'hunter', name: '猎人', category: 'shu', copies: 2, timing: 'reaction', text: '对方达成十字连线后，消除对方 5 颗子。' },
  { id: 'idiot', name: '白痴', category: 'shu', copies: 4, timing: 'reaction', text: '对方使用牌时，令该牌无效。' },
  { id: 'knight', name: '骑士', category: 'yi', copies: 2, timing: 'prePlace', text: '对方下回合若使用贪牌，则该贪牌无效；否则你摸 2 张牌。' },
  { id: 'dreamweaver', name: '摄梦人', category: 'shu', copies: 2, timing: 'reaction', text: '对方使用术牌后，令其无效并获得该术牌。' },
  { id: 'demonHunter', name: '猎魔人', category: 'yi', copies: 2, timing: 'prePlace', text: '令对方弃掉手中所有贪牌；若弃牌数为 0，你也弃掉手中所有贪牌。' },
  { id: 'werewolf', name: '狼人', category: 'tan', copies: 6, timing: 'prePlace', text: '额外落 1 子；可叠加打出，每张额外 1 子。' },
  { id: 'wolfKing', name: '狼王', category: 'tan', copies: 2, timing: 'prePlace', text: '额外落 4 子。' },
  { id: 'whiteWolfKing', name: '白狼王', category: 'tan', copies: 2, timing: 'prePlace', text: '消除自己 2 子，消除对方 5 子。' },
  { id: 'wolfBeauty', name: '狼美人', category: 'tan', copies: 2, timing: 'prePlace', text: '展示对方 1 张牌；若为义牌或贪牌，其下回合必须且只能出这张牌；否则该牌丢弃。' },
  { id: 'nightmare', name: '噩梦之影', category: 'tan', copies: 2, timing: 'prePlace', text: '对方接下来两回合不可使用牌。' },
  { id: 'undeadKnight', name: '恶灵骑士', category: 'shu', copies: 2, timing: 'reaction', text: '对方对你使用牌时，打出此牌令效果反弹。' },
  { id: 'miracleMerchant', name: '奇迹商人', category: 'yi', copies: 2, timing: 'prePlace', text: '获得对方 1 张牌，再交还对方 1 张牌；两张不是同一张则摸 1 张牌。' },
  { id: 'thief', name: '盗贼', category: 'tan', copies: 2, timing: 'prePlace', text: '获得对方 2 张牌并标记为「盗」；每张标记牌若不因使用而离开你的手牌，对方盲选从你手里偷走 1 张牌（可连锁）。' },
  { id: 'prince', name: '定序王子', category: 'yi', copies: 2, timing: 'prePlace', text: '本次落子后额外获得一个回合。' },
  { id: 'timeWolf', name: '蚀时狼妃', category: 'tan', copies: 2, timing: 'prePlace', text: '摸 1 张牌，并可立即使用至多 2 张牌。' },
  { id: 'whiteLady', name: '纯白之女', category: 'shu', copies: 2, timing: 'reaction', text: '对方落子达成十字连线条件后，将本次对方落的子变成自己的。' },
  { id: 'wolfWitch', name: '狼巫', category: 'tan', copies: 2, timing: 'prePlace', text: '本回合立即额外落 1 子，之后两个回合的常规落子也额外 +1 子。' },
  { id: 'bomber', name: '炸弹人', category: 'shu', copies: 2, timing: 'reaction', text: '对方达成十字连线条件后，清除一个 5×5 范围内的所有棋子。' },
  { id: 'wildChild', name: '野孩子', category: 'tan', copies: 2, timing: 'prePlace', text: '展示对方 1 张牌；若为贪牌则你落 4 子，否则摸 2 张牌；不占落子前出牌次数。' },
  { id: 'secretAdmirer', name: '暗恋者', category: 'yi', copies: 2, timing: 'prePlace', text: '将对方上个回合落的所有子变成自己的。' },
  { id: 'gravedigger', name: '守墓人', category: 'yi', copies: 1, timing: 'prePlace', text: '从弃牌堆随机取 1 张使用；若为义牌则继续重复。' },
  { id: 'gargoyle', name: '石像鬼', category: 'tan', copies: 1, timing: 'prePlace', text: '从牌堆随机取 1 张使用；若为贪牌则继续重复。' },
  { id: 'cupid', name: '丘比特', category: 'yi', copies: 2, timing: 'prePlace', text: '接下来两个回合，每回合开始时可以额外选择一次：出一次牌或摸一张牌。' },
  { id: 'foxSpirit', name: '咒狐', category: 'shu', copies: 1, timing: 'auto', text: '对方达成十字连线且判定失败时，若此牌在你手中，视为你胜利；被预言家展示后进弃牌堆。' },
  { id: 'bloodMoon', name: '血月使徒', category: 'tan', copies: 2, timing: 'prePlace', text: '接下来两回合双方只能使用贪牌，且不使用牌将无法摸牌，直接进入落子。' },
  { id: 'magician', name: '魔术师', category: 'yi', copies: 1, timing: 'prePlace', text: '交换双方手牌。' },
  { id: 'crow', name: '乌鸦', category: 'yi', copies: 2, timing: 'prePlace', text: '对方接下来两次出牌前必须丢弃 1 张牌，否则无法使用任何牌。' },
];

export const CARD_BY_ID: Record<string, CardDef> = Object.fromEntries(CARDS.map((c) => [c.id, c]));

export const DECK_SIZE = CARDS.reduce((n, c) => n + c.copies, 0); // 70

export interface CardInstance {
  /** 唯一实例 id，用于跟踪牌的去向。 */
  uid: number;
  defId: string;
  /** 盗贼标记：被这个角色偷来的牌，左上角显示「盗」。 */
  thiefMark?: boolean;
}

let nextUid = 1;

export function makeCard(defId: string): CardInstance {
  return { uid: nextUid++, defId };
}

export function cardName(card: CardInstance): string {
  return CARD_BY_ID[card.defId]?.name ?? card.defId;
}
