/** 规则说明与卡牌图鉴的静态内容，供大厅和对局内弹窗使用。 */

import { CARDS, CATEGORY_NAMES, type CardDef } from './cards.ts';

export interface RuleSection {
  title: string;
  body: string[];
}

export const RULE_SECTIONS: RuleSection[] = [
  {
    title: '基本设定',
    body: [
      '棋盘 15×15，双方轮流落子，先手开局 4 张手牌、后手 6 张，手牌上限 7 张。',
      '牌堆共 70 张（术 25 / 义 20 / 贪 25），抽空时把弃牌堆洗回继续。',
      '先后手由系统随机决定。',
    ],
  },
  {
    title: '胜负',
    body: [
      '同一行、同一列或同一条对角线上连续 10 颗同色棋子，开启「判定窗口」。',
      '窗口结算后若这条线还在，达成方获胜。',
      '若败方手里有「咒狐」，则改判败方获胜。',
      '棋盘 225 格全部落满则平局（最后一手若同时成线，先判连线）。',
    ],
  },
  {
    title: '回合流程',
    body: [
      '回合开始必须二选一：出一张贪牌/义牌，或者摸一张牌——不能跳过直接落子。',
      '出牌或摸牌结算完会自动进入落子；如果有额外动作（丘比特、蚀时狼妃等），要等这些动作用完再自动进入，也可以提前手动进入落子。',
      '之后进入落子阶段：基础落 1 子，加上卡牌和进度带来的额外落子。',
      '落子结束后结算五连奖励，然后手牌超过 7 张的弃到 7 张。',
      '第 11、21、31、41 轮起，双方基础落子值各 +1。',
    ],
  },
  {
    title: '五连奖励',
    body: [
      '每一条同色连续线在长度首次达到 5 时计一次「五子连线」，摸 1 张牌。',
      '同一条线继续延长不重复计数；横、竖、两条斜线各自成立时分别计数。',
      '达成十字连线的那条线不计奖励。',
    ],
  },
  {
    title: '卡牌类型',
    body: [
      '术牌：只能用于响应，不能作为回合开始的主动出牌。',
      '义牌 / 贪牌：在落子前主动使用，消耗 1 次出牌次数。',
      '部分牌写着「不占出牌次数」（如预言家在特定条件下、野孩子），打出后还能继续出牌。',
      '所有卡牌效果都在落子前结算完毕，再进入落子阶段。',
    ],
  },
  {
    title: '术牌与响应窗口',
    body: [
      '当有人出牌、棋子将被消除、或达成十字连线时，可能会开启响应窗口。',
      '响应顺序：后手优先；双方都放弃时窗口关闭。',
      '可以连锁：白痴无效一张牌，摄梦人可以无效这张白痴并把它夺走。',
      '结算按后进先出；被无效的牌不再产生任何效果。',
      '守卫等对方选完消除目标后才询问是否保护，不能在出牌窗口提前交；只保住自己名下的棋子，纯白之女的转化挡不住。',
      '摄梦人只能反制术牌，不能直接冲着义牌/贪牌使用。',
      '自动效果（平民/老流氓凑对弃牌摸牌、五连奖励摸牌等）不需要出牌，也不会开启响应窗口，白痴和摄梦人都无法无效。',
    ],
  },
  {
    title: '判定窗口',
    body: [
      '十字连线成立后先开判定窗口，双方可以打出猎人、炸弹人、纯白之女、白痴、摄梦人、恶灵骑士；守卫要等消除目标确定后再询问。',
      '猎人：点选对方最多 5 颗棋子消除。',
      '炸弹人：点选一个格子作为中心，清除 5×5 范围内的棋子。',
      '纯白之女：把达成连线一方本回合落下的所有棋子变成自己的（只有未达成连线的一方可以使用）。',
      '窗口结算后重新检查连线；线被拆掉则对局继续。',
    ],
  },
  {
    title: '常见状态',
    body: [
      '噩梦之影：对方 2 回合不能出牌，但仍可以摸牌。',
      '血月使徒：双方 2 回合只能出贪牌，且不能摸牌，不出牌直接进入落子。',
      '狼美人：被指定的下回合只能出那张牌。',
      '乌鸦：对方接下来两次出牌前必须先弃一张牌，术牌也算一次出牌。',
      '骑士：对方下回合出的第一张贪牌无效；若没出贪牌，你摸 2 张牌。',
    ],
  },
];

const CATEGORY_ORDER: Array<CardDef['category']> = ['shu', 'yi', 'tan'];

function cardImage(id: string): string {
  return `${import.meta.env.BASE_URL}cards/${id}.webp`;
}

export function renderRulesHtml(): string {
  return RULE_SECTIONS.map(
    (s, i) => `
      <section class="rule-block">
        <h4>${i + 1}. ${s.title}</h4>
        <ul>${s.body.map((p) => `<li>${p}</li>`).join('')}</ul>
      </section>`,
  ).join('');
}

export function renderCardsHtml(): string {
  const tabs = `<div class="codex-tabs">
    <button class="codex-tab active" data-cat="all">全部</button>
    <button class="codex-tab" data-cat="shu">术牌</button>
    <button class="codex-tab" data-cat="yi">义牌</button>
    <button class="codex-tab" data-cat="tan">贪牌</button>
  </div>`;
  const groups = CATEGORY_ORDER.map((cat) => {
    const list = CARDS.filter((c) => c.category === cat);
    return `
      <section class="codex-group" data-cat="${cat}">
        <h4 class="codex-title ${cat}">${CATEGORY_NAMES[cat]}牌 · ${list.length} 种</h4>
        <div class="codex-grid">
          ${list
            .map(
              (c) => `
            <article class="codex-card">
              <img src="${cardImage(c.id)}" alt="${c.name}" loading="lazy" />
              <div class="codex-body">
                <div class="codex-head">
                  <b>${c.name}</b>
                  <span class="codex-count">×${c.copies}</span>
                </div>
                <p>${c.text}</p>
              </div>
            </article>`,
            )
            .join('')}
        </div>
      </section>`;
  }).join('');
  return `<div class="codex">${tabs}<div class="codex-list">${groups}</div></div>`;
}
