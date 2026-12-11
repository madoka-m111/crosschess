import './style.css';
import { PLAYER_NAMES, SIZE } from './board.ts';
import { CARDS, CARD_BY_ID, CATEGORY_NAMES } from './cards.ts';
import type { HandCard, Side, Snapshot } from './protocol.ts';
import { createRoomClient, type RoomClient } from './net.ts';
import { renderCardsHtml, renderRulesHtml } from './guide.ts';

const TRANSPORT = (import.meta.env.VITE_TRANSPORT as string | undefined) ?? 'ws';

const app = document.querySelector<HTMLDivElement>('#app')!;
app.innerHTML = `
  <div class="top-banner" id="top-banner"></div>
  <div class="shell" id="shell">
    <aside class="side">
      <div class="brand">
        <h1>狼人杀十子棋</h1>
        <span class="sub">15×15 · 十子连线 · 牌组对战</span>
      </div>
      <div class="hud" id="hud">
        <span class="turn-dot black" id="turn-dot"></span>
        <span class="who" id="who">未进入房间</span>
        <span class="meta" id="meta"></span>
        <span class="spacer"></span>
        <span class="room-badge" id="room-badge" hidden></span>
        <button id="hud-rules">规则</button>
        <button id="hud-cards">图鉴</button>
        <button id="restart" hidden>重开</button>
        <button id="leave">离开</button>
      </div>
      <div class="actionbar" id="actionbar" hidden>
        <span class="budget" id="budget"></span>
        <span class="spacer"></span>
        <button id="btn-draw">摸一张</button>
        <button id="btn-end">进入落子</button>
      </div>
      <div class="pendingbar" id="pendingbar" hidden>
        <span id="pending-prompt"></span>
        <div class="pending-list" id="pending-list"></div>
        <span id="pending-count"></span>
        <button id="pending-confirm">确认</button>
      </div>
      <div class="pendingbar" id="windowbar" hidden>
        <span id="window-prompt"></span>
        <div class="pending-list" id="window-list"></div>
        <button id="window-pass">放弃响应</button>
      </div>
      <div class="panel" id="opp-panel">
        <h3>对手</h3>
        <div class="opp-info" id="opp-info">未连接</div>
      </div>
      <div class="piles" id="piles"><span id="deck-count">牌堆 --</span><span id="discard-count">弃牌堆 --</span></div>
      <div class="mobile-tools" id="mobile-tools">
    <button id="m-log">记录</button>
    <button id="m-rules">规则</button>
    <button id="m-cards">图鉴</button>
  </div>
      <div class="hand-area" id="hand-area">
        <div class="hand-fx" id="hand-fx"></div>
        <div class="discard-notice" id="discard-notice" hidden>
          <b id="discard-label">需要弃牌</b>
          <span id="discard-reason"></span>
          <em>点手牌看效果，再点一次弃掉</em>
        </div>
        <div class="card-tip" id="card-tip" hidden>
          <div class="tip-head">
            <span class="tip-name" id="tip-name"></span>
            <span class="tip-cat" id="tip-cat"></span>
          </div>
          <p class="tip-text" id="tip-text"></p>
          <p class="tip-hint" id="tip-hint">再点一次这张牌打出</p>
        </div>
        <div class="hand-strip" id="hand-strip"></div>
      </div>
    </aside>
    <main>
      <div class="board-col">
        <div class="board-wrap" id="board-wrap">
          <canvas id="board" width="660" height="660"></canvas>
          <div class="banner" id="banner">
            <div>
              <h2 id="banner-title"></h2>
              <p id="banner-sub"></p>
              <button id="again" hidden>再来一局</button>
            </div>
          </div>
          <div class="waiting" id="waiting" hidden>
            <div>
              <p id="waiting-text">把链接发给朋友，等他进房间</p>
              <div class="link-box" id="waiting-link"></div>
              <button id="copy-waiting">复制链接</button>
            </div>
          </div>
        </div>
        <p class="hint" id="hint">点击交叉点落子</p>
      </div>
      <aside class="panel log-col">
        <h3>对局记录</h3>
        <div class="log" id="log"></div>
      </aside>
    </main>
  </div>

  <div class="lobby" id="lobby">
    <div class="lobby-card">
      <h1>狼人杀十子棋</h1>
      <p class="sub">开一个房间，把链接发给朋友，两边同时在线就能下。</p>
      <button type="button" class="primary" id="create">创建房间</button>
      <div class="or">或者加入朋友的房间</div>
      <div class="join-row">
        <input id="code-input" maxlength="4" placeholder="房间码" autocomplete="off" />
        <button type="button" id="join">加入</button>
      </div>
      <div class="lobby-links">
        <button id="lobby-rules">查看规则</button>
        <button id="lobby-cards">查看图鉴</button>
      </div>
      <p class="err" id="lobby-err"></p>
    </div>
  </div>
  <div class="modal" id="modal" hidden>
    <div class="modal-panel">
      <div class="modal-head">
        <h3 id="modal-title"></h3>
        <button id="modal-close">关闭</button>
      </div>
      <div class="modal-body" id="modal-body"></div>
    </div>
  </div>
  <div class="card-pop" id="card-pop" hidden>
    <div class="pop-head">
      <b id="pop-name"></b>
      <span id="pop-cat"></span>
      <button id="pop-close" aria-label="关闭">×</button>
    </div>
    <p id="pop-text"></p>
    <p class="pop-hint" id="pop-hint"></p>
    <button class="primary" id="pop-play" hidden>打出这张牌</button>
  </div>

  <div class="toast" id="toast"></div>
`;

const canvas = document.querySelector<HTMLCanvasElement>('#board')!;
const ctx = canvas.getContext('2d')!;

const PAD = 34;
const VIEW = 660;
const LETTERS = 'ABCDEFGHIJKLMNO';

const el = {
  lobby: document.querySelector<HTMLElement>('#lobby')!,
  lobbyErr: document.querySelector<HTMLElement>('#lobby-err')!,
  codeInput: document.querySelector<HTMLInputElement>('#code-input')!,
  joinBtn: document.querySelector<HTMLButtonElement>('#join')!,
  createBtn: document.querySelector<HTMLButtonElement>('#create')!,
  turnDot: document.querySelector<HTMLElement>('#turn-dot')!,
  who: document.querySelector<HTMLElement>('#who')!,
  meta: document.querySelector<HTMLElement>('#meta')!,
  roomBadge: document.querySelector<HTMLElement>('#room-badge')!,
  restart: document.querySelector<HTMLButtonElement>('#restart')!,
  again: document.querySelector<HTMLButtonElement>('#again')!,
  waiting: document.querySelector<HTMLElement>('#waiting')!,
  waitingLink: document.querySelector<HTMLElement>('#waiting-link')!,
  waitingText: document.querySelector<HTMLElement>('#waiting-text')!,
  handStrip: document.querySelector<HTMLElement>('#hand-strip')!,
  cardTip: document.querySelector<HTMLElement>('#card-tip')!,
  tipName: document.querySelector<HTMLElement>('#tip-name')!,
  tipCat: document.querySelector<HTMLElement>('#tip-cat')!,
  tipText: document.querySelector<HTMLElement>('#tip-text')!,
  tipHint: document.querySelector<HTMLElement>('#tip-hint')!,
  oppInfo: document.querySelector<HTMLElement>('#opp-info')!,
  hud: document.querySelector<HTMLElement>('#hud')!,
  oppPanel: document.querySelector<HTMLElement>('#opp-panel')!,
  boardWrap: document.querySelector<HTMLElement>('#board-wrap')!,
  boardCol: document.querySelector<HTMLElement>('.board-col')!,
  handArea: document.querySelector<HTMLElement>('#hand-area')!,
  discardNotice: document.querySelector<HTMLElement>('#discard-notice')!,
  discardLabel: document.querySelector<HTMLElement>('#discard-label')!,
  discardReason: document.querySelector<HTMLElement>('#discard-reason')!,
  piles: document.querySelector<HTMLElement>('#piles')!,
  deckCount: document.querySelector<HTMLElement>('#deck-count')!,
  discardCount: document.querySelector<HTMLElement>('#discard-count')!,
  handFx: document.querySelector<HTMLElement>('#hand-fx')!,
  cardPop: document.querySelector<HTMLElement>('#card-pop')!,
  popName: document.querySelector<HTMLElement>('#pop-name')!,
  popCat: document.querySelector<HTMLElement>('#pop-cat')!,
  popText: document.querySelector<HTMLElement>('#pop-text')!,
  popHint: document.querySelector<HTMLElement>('#pop-hint')!,
  popPlay: document.querySelector<HTMLButtonElement>('#pop-play')!,
  modal: document.querySelector<HTMLElement>('#modal')!,
  modalTitle: document.querySelector<HTMLElement>('#modal-title')!,
  modalBody: document.querySelector<HTMLElement>('#modal-body')!,
  topBanner: document.querySelector<HTMLElement>('#top-banner')!,  countOpp: document.querySelector<HTMLElement>('#count-opp')!,
  log: document.querySelector<HTMLElement>('#log')!,
  banner: document.querySelector<HTMLElement>('#banner')!,
  bannerTitle: document.querySelector<HTMLElement>('#banner-title')!,
  bannerSub: document.querySelector<HTMLElement>('#banner-sub')!,
  hint: document.querySelector<HTMLElement>('#hint')!,
  actionbar: document.querySelector<HTMLElement>('#actionbar')!,
  budget: document.querySelector<HTMLElement>('#budget')!,
  btnDraw: document.querySelector<HTMLButtonElement>('#btn-draw')!,
  btnEnd: document.querySelector<HTMLButtonElement>('#btn-end')!,
  pendingbar: document.querySelector<HTMLElement>('#pendingbar')!,
  pendingPrompt: document.querySelector<HTMLElement>('#pending-prompt')!,
  pendingList: document.querySelector<HTMLElement>('#pending-list')!,
  pendingCount: document.querySelector<HTMLElement>('#pending-count')!,
  pendingConfirm: document.querySelector<HTMLButtonElement>('#pending-confirm')!,
  windowbar: document.querySelector<HTMLElement>('#windowbar')!,
  windowPrompt: document.querySelector<HTMLElement>('#window-prompt')!,
  windowList: document.querySelector<HTMLElement>('#window-list')!,
  windowPass: document.querySelector<HTMLButtonElement>('#window-pass')!,
  toast: document.querySelector<HTMLElement>('#toast')!,
};

let snap: Snapshot | null = null;
let room: RoomClient | null = null;
let hover: { x: number; y: number } | null = null;
let pendingKey = '';
let selection: number[] = [];
let previewUid: number | null = null;
let modalKind: 'rules' | 'cards' | 'log' | 'card' | null = null;

const isMobileView = (): boolean => window.matchMedia('(max-width: 820px)').matches;

let popUid: number | null = null;
let leavingRoom = false;
let lastLogCount = 0;
let lastStartedAt = 0;
let lastRoomCode = '';
let bannerTimer = 0;

function showTopBanner(text: string): void {
  el.topBanner.textContent = text;
  el.topBanner.classList.add('show');
  window.clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => el.topBanner.classList.remove('show'), 2600);
}

/** 手机端：棋盘取「棋盘区剩余宽高」的较小值，铺满可用空间。 */
function layoutMobile(): void {
  if (!isMobileView()) {
    el.boardWrap.style.width = '';
    el.boardWrap.style.height = '';
    return;
  }
  const size = Math.max(140, Math.min(el.boardCol.clientWidth, el.boardCol.clientHeight));
  el.boardWrap.style.width = `${Math.floor(size)}px`;
  el.boardWrap.style.height = `${Math.floor(size)}px`;
}

function relayout(): void {
  requestAnimationFrame(() => {
    layoutMobile();
    requestAnimationFrame(layoutMobile);
    layoutHandOverlap();
  });
}

/** 手机端：手牌太多时用负边距叠起来，保证不溢出屏幕。 */
function layoutHandOverlap(): void {
  const cards = Array.from(el.handStrip.children).filter(
    (n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('hand-card'),
  );
  for (const c of cards) {
    c.style.marginLeft = '';
    c.style.zIndex = '';
  }
  if (!isMobileView() || cards.length < 2) return;
  const gap = 6;
  const avail = el.handStrip.clientWidth - 12;
  const cw = cards[0].offsetWidth;
  const total = cards.length * cw + (cards.length - 1) * gap;
  if (total <= avail) return;
  const overlap = Math.min((total - avail) / (cards.length - 1), cw - 22);
  cards.forEach((c, i) => {
    if (i === 0) return;
    c.style.marginLeft = `-${overlap.toFixed(1)}px`;
    c.style.zIndex = String(i);
  });
}

function showCardPop(uid: number): void {
  const card = snap?.you.find((c) => c.uid === uid);
  const def = card ? CARD_BY_ID[card.id] : undefined;
  if (!card || !def) return;
  popUid = uid;
  el.popName.textContent = def.name;
  el.popCat.textContent = `${CATEGORY_NAMES[def.category]}牌`;
  el.popCat.className = `pop-cat ${def.category}`;
  el.popText.textContent = def.text;
  const hd = handDiscardInfo();
  if (hd) {
    el.popHint.textContent = `${hd.reason}，再点一次${hd.verb}`;
    el.popPlay.textContent = hd.mode === 'give' ? '交出这张牌' : '丢弃这张牌';
    el.popPlay.hidden = !hd.set.has(uid) || !snap?.oppConnected;
  } else {
    el.popHint.textContent = '';
    el.popPlay.textContent = '打出这张牌';
    el.popPlay.hidden = !card.ok || !snap?.oppConnected;
  }
  el.popPlay.dataset.uid = String(uid);
  el.cardPop.hidden = false;
}

function hideCardPop(): void {
  popUid = null;
  el.cardPop.hidden = true;
}

let lastPulseSeq = 0;

/** 平民触发时的金光动画。 */
function playCommonerFx(): void {
  const box = el.handFx;
  box.innerHTML = `<div class="cfx">
    <div class="cfx-cards"><span class="cfx-card">平民</span><span class="cfx-card">平民</span></div>
    <div class="cfx-text">平民触发 · 弃 2 张 · 摸 3 张牌</div>
  </div>`;
  box.classList.remove('on');
  void box.offsetWidth;
  box.classList.add('on');
  window.setTimeout(() => {
    box.classList.remove('on');
    box.innerHTML = '';
  }, 1600);
}

function logRowsHtml(s: Snapshot): string {
  return s.log
    .map((entry) => {
      const cls = entry.kind === 'win' ? 'win' : entry.kind === 'card' ? 'card' : entry.player === s.side ? 'self' : '';
      // 开局那条记录补上“本局你是黑/白方”，每个玩家看到的不一样
      const note = entry.kind === 'start' ? `（本局你是${PLAYER_NAMES[s.side]}）` : '';
      return `<div class="row ${cls}">${logHtml(entry.text)}${note}</div>`;
    })
    .join('');
}

const stoneKey = (x: number, y: number): number => y * 16 + x;

function cardImage(id: string): string {
  return `${import.meta.env.BASE_URL}cards/${id}.webp`;
}

function cardTile(c: HandCard, responding = false): string {
  const hd = handDiscardInfo();
  const cls = [
    'hand-card',
    c.ok || responding ? '' : 'dim',
    previewUid === c.uid ? 'preview' : '',
    responding ? 'respond' : '',
    hd && hd.set.has(c.uid) ? (hd.mode === 'give' ? 'giveable' : 'discardable') : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<button class="${cls}" data-uid="${c.uid}" title="${c.n}">${
    c.thief ? '<span class="thief-badge">盗</span>' : ''
  }<img src="${cardImage(c.id)}" alt="${c.n}" draggable="false" /></button>`;
}

const HAND_SELECT_EFFECTS = new Set([
  'trim-hand',
  'crow-discard',
  'crow-respond',
  'miracleMerchant-give',
]);

/** 当前待选择是不是「直接从手牌里选」，这种在手上点两次完成。 */
function handDiscardInfo(): {
  set: Set<number>;
  remain: number;
  reason: string;
  mode: 'discard' | 'give';
  label: string;
  verb: string;
} | null {
  const pd = snap?.pending;
  if (!pd || !pd.you || !pd.effect) return null;
  if (!HAND_SELECT_EFFECTS.has(pd.effect)) return null;
  let reason = '';
  let mode: 'discard' | 'give' = 'discard';
  if (pd.effect === 'trim-hand') reason = '手牌超过 7 张';
  else if (pd.effect === 'crow-discard') reason = '乌鸦诅咒：出牌前必须先弃一张';
  else if (pd.effect === 'crow-respond') reason = '乌鸦诅咒：响应前必须先弃一张';
  else {
    reason = '奇迹商人：选择一张牌还回去';
    mode = 'give';
  }
  return {
    set: new Set(pd.cards.map((c) => c.uid)),
    remain: pd.max,
    reason,
    mode,
    label: mode === 'give' ? '需要还牌' : '需要弃牌',
    verb: mode === 'give' ? '交出' : '弃掉',
  };
}

/** 对局记录里把牌名变成可点击的按钮。 */
const CARD_NAME_TO_ID = new Map(CARDS.map((c) => [c.name, c.id]));
const CARD_NAME_RE = new RegExp(
  [...CARD_NAME_TO_ID.keys()]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'g',
);

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch);
}

function logHtml(text: string): string {
  return escapeHtml(text).replace(CARD_NAME_RE, (m) => {
    const id = CARD_NAME_TO_ID.get(m);
    return id ? `<button class="log-card" data-card-id="${id}">${m}</button>` : m;
  });
}

const cell = (VIEW - PAD * 2) / (SIZE - 1);
const px = (i: number): number => PAD + i * cell;

function setupCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = VIEW * dpr;
  canvas.height = VIEW * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function stoneAt(x: number, y: number): Side | null {
  if (!snap) return null;
  return snap.board[y * snap.size + x] ?? null;
}

function drawStone(cx: number, cy: number, player: Side): void {
  const r = cell * 0.42;
  const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
  if (player === 0) {
    grad.addColorStop(0, '#6b6b6b');
    grad.addColorStop(0.6, '#1b1b1b');
    grad.addColorStop(1, '#000');
  } else {
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.75, '#efe9dc');
    grad.addColorStop(1, '#c9c0ad');
  }
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.strokeStyle = player === 0 ? 'rgba(0,0,0,0.6)' : 'rgba(120,105,80,0.5)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function myTurn(): boolean {
  return !!snap && snap.oppConnected && snap.phase === 'placing' && snap.side === snap.current;
}

function drawBoard(): void {
  const g = ctx.createLinearGradient(0, 0, VIEW, VIEW);
  g.addColorStop(0, '#f2d29b');
  g.addColorStop(0.45, '#e0b273');
  g.addColorStop(1, '#c8934f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, VIEW, VIEW);

  ctx.strokeStyle = 'rgba(90, 62, 26, 0.55)';
  ctx.lineWidth = 1;
  for (let i = 0; i < SIZE; i++) {
    const p = px(i);
    ctx.beginPath();
    ctx.moveTo(PAD, p);
    ctx.lineTo(VIEW - PAD, p);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p, PAD);
    ctx.lineTo(p, VIEW - PAD);
    ctx.stroke();
  }

  ctx.fillStyle = 'rgba(70, 46, 18, 0.7)';
  for (const [sx, sy] of [[3, 3], [11, 3], [3, 11], [11, 11], [7, 7]]) {
    ctx.beginPath();
    ctx.arc(px(sx), px(sy), 3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(70, 46, 18, 0.65)';
  ctx.font = '11px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < SIZE; i++) {
    ctx.fillText(LETTERS[i], px(i), PAD - 17);
    ctx.fillText(String(i + 1), PAD - 19, px(i));
  }

  if (!snap) return;

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const stone = stoneAt(x, y);
      if (stone !== null) drawStone(px(x), px(y), stone);
    }
  }

  if (snap.last && stoneAt(snap.last.x, snap.last.y) !== null) {
    ctx.beginPath();
    ctx.arc(px(snap.last.x), px(snap.last.y), cell * 0.42 * 0.55, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(217, 169, 76, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 选目标时：可选的棋子描虚线圈，已选的用红色圆环高亮
  if (snap.pending && snap.pending.you) {
    for (const s of snap.pending.stones) {
      const k = stoneKey(s.x, s.y);
      const picked = selection.includes(k);
      const cx = px(s.x);
      const cy = px(s.y);
      if (picked) {
        // 外圈红环 + 内圈细环 + 淡红色填充，保证在任何底色上都看得清
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.52, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 70, 70, 0.28)';
        ctx.fill();
        ctx.strokeStyle = '#ff4d4d';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.34, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 120, 120, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(217, 169, 76, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  // 炸弹人：显示 5×5 区域预览
  if (snap.pending?.you && snap.pending.kind === 'cell' && selection.length > 0) {
    const k = selection[0];
    const cx = k % 16;
    const cy = Math.floor(k / 16);
    const x0 = Math.max(0, cx - 2);
    const y0 = Math.max(0, cy - 2);
    const x1 = Math.min(SIZE - 1, cx + 2);
    const y1 = Math.min(SIZE - 1, cy + 2);
    ctx.fillStyle = 'rgba(217, 120, 76, 0.18)';
    ctx.fillRect(px(x0) - cell * 0.5, px(y0) - cell * 0.5, (x1 - x0 + 1) * cell, (y1 - y0 + 1) * cell);
    ctx.strokeStyle = 'rgba(217, 120, 76, 0.8)';
    ctx.lineWidth = 2;
    ctx.strokeRect(px(x0) - cell * 0.5, px(y0) - cell * 0.5, (x1 - x0 + 1) * cell, (y1 - y0 + 1) * cell);
  }

  if (hover && myTurn() && stoneAt(hover.x, hover.y) === null) {
    ctx.beginPath();
    ctx.arc(px(hover.x), px(hover.y), cell * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = snap.side === 0 ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.35)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(217,169,76,0.9)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function sideName(side: Side): string {
  return side === 0 ? '黑方' : '白方';
}

function shareLink(): string {
  return snap ? `${location.origin}${location.pathname}?room=${snap.code}` : '';
}

function showToast(msg: string): void {
  el.toast.textContent = msg;
  el.toast.classList.toggle('show', msg.length > 0);
  if (msg) window.setTimeout(() => el.toast.classList.remove('show'), 2600);
}

function syncPending(): void {
  const pd = snap?.pending;
  const k = pd ? `${pd.prompt}|${pd.min}|${pd.max}|${pd.stones.length}|${pd.cards.length}` : '';
  if (k !== pendingKey) {
    pendingKey = k;
    selection = [];
  }
}

function render(): void {
  syncPending();
  drawBoard();

  if (!snap) {
    el.who.textContent = '未进入房间';
    el.meta.textContent = '';
    return;
  }

  el.roomBadge.hidden = false;
  el.roomBadge.textContent = `房间 ${snap.code}`;
  el.waitingLink.textContent = shareLink();

  // 还没到齐：只显示房间信息，不发牌、不进入回合
  if (snap.waiting) {
    el.oppInfo.innerHTML = '<span class="meta">等待对手加入</span>';
    el.handStrip.innerHTML = '<span class="hint">对手加入后发牌</span>';
    el.cardTip.hidden = true;
    el.turnDot.className = 'turn-dot';
    el.who.textContent = '等待对手';
    el.meta.textContent = '对手进来后自动开局';
    el.actionbar.hidden = true;
    el.pendingbar.hidden = true;
    el.windowbar.hidden = true;
    el.waiting.hidden = false;
    el.restart.hidden = true;
    el.again.hidden = true;
    el.banner.classList.remove('show');
    el.log.innerHTML = '<div class="row">等对手进来后随机决定先后手并发牌</div>';
    el.hint.textContent = '把链接发给朋友，他进来后自动开局';
    lastRoomCode = snap.code;
    lastLogCount = 0;
    relayout();
    return;
  }

  if (snap.oppConnected) {
    const unknown = snap.oppCount - snap.known.length;
    const chips = snap.known
      .map((c) => `<button class="known-card ${c.c}" data-card-id="${c.id}">${c.n}</button>`)
      .join('');
    const meta =
      snap.known.length === 0
        ? `${snap.oppCount} 张 · 未公开`
        : unknown > 0
          ? `${snap.oppCount} 张 · 已知 ${snap.known.length} 张 · 未公开 ${unknown} 张`
          : `${snap.oppCount} 张 · 全部已知`;
    el.oppInfo.innerHTML = `<span class="player-name">${sideName(snap.side === 0 ? 1 : 0)}</span><span class="meta">${meta}</span>${
      chips ? `<div class="opp-known">${chips}</div>` : ''
    }`;
  } else {
    el.oppInfo.innerHTML = '<span class="meta">对手未连接</span>';
  }

  // 牌堆 / 弃牌堆剩余
  el.deckCount.textContent = `牌堆 ${snap.deckCount} 张`;
  el.discardCount.textContent = `弃牌堆 ${snap.discardCount} 张`;

  // 平民触发特效
  if (snap.pulse) {
    if (lastPulseSeq === 0) lastPulseSeq = snap.pulse.seq;
    else if (snap.pulse.seq !== lastPulseSeq) {
      lastPulseSeq = snap.pulse.seq;
      if (snap.pulse.player === snap.side) playCommonerFx();
    }
  }

  const respondable = new Set(
    snap.window && snap.window.you && !snap.pending ? snap.window.options.map((o) => o.uid) : [],
  );
  el.handStrip.innerHTML = snap.you.length
    ? snap.you.map((c) => cardTile(c, respondable.has(c.uid))).join('')
    : '<span class="hint">手牌是空的</span>';

  const preview = snap.you.find((c) => c.uid === previewUid) ?? null;
  if (preview) {
    const def = CARD_BY_ID[preview.id];
    el.cardTip.hidden = false;
    el.tipName.textContent = preview.n;
    el.tipCat.textContent = def ? CATEGORY_NAMES[def.category] + '牌' : '';
    el.tipCat.className = `tip-cat ${preview.c}`;
    el.tipText.textContent = def?.text ?? '';
    el.tipHint.textContent = (() => {
      const hd = handDiscardInfo();
      return hd ? `再点一次${hd.verb}` : '再点一次这张牌打出';
    })();
  } else {
    el.cardTip.hidden = true;
  }

  const yours = snap.side === snap.current;
  el.turnDot.className = `turn-dot ${snap.current === 0 ? 'black' : 'white'}`;
  if (snap.phase === 'over') {
    el.who.textContent = '对局结束';
    el.meta.textContent = `第 ${snap.round} 轮结束`;
  } else if (snap.phase === 'play') {
    el.who.textContent = yours ? '你的出牌阶段' : '对手出牌中';
    el.meta.textContent = `第 ${snap.round} 轮 · 本回合还可出 ${snap.playBudget} 张`;
  } else {
    el.who.textContent = yours ? '你的落子阶段' : '对手落子中';
    el.meta.textContent = `第 ${snap.round} 轮 · 待落 ${snap.stonesLeft} 子 · 基础 ${snap.base}`;
  }

  el.actionbar.hidden = !(snap.phase === 'play' && yours && snap.oppConnected);
  el.budget.textContent = `本回合可出 ${snap.playBudget} 张`;
  el.btnDraw.hidden = !snap.canDraw;
  el.btnEnd.hidden = !snap.canEnd;

  const pd = snap.pending;
  const handDiscard = handDiscardInfo();
  el.pendingbar.classList.toggle(
    'card-choice',
    !handDiscard && !!pd && (pd.kind === 'enemyCards' || pd.kind === 'ownCards' || pd.kind === 'guard'),
  );
  if (pd && pd.you && snap.oppConnected && !handDiscard) {
    el.pendingbar.hidden = false;
    el.pendingPrompt.textContent = pd.prompt;
    el.pendingCount.textContent = `已选 ${selection.length}/${pd.max}`;
    if (pd.kind === 'enemyCards' || pd.kind === 'ownCards' || pd.kind === 'guard') {
      el.pendingList.innerHTML =
        pd.cards
          .map((c) => {
            const cls = pd.hidden ? 'back' : c.c;
            const label = pd.hidden ? '?' : c.n;
            return `<button class="card ${cls} ${selection.includes(c.uid) ? 'sel' : ''}" data-sel="${c.uid}">${label}</button>`;
          })
          .join('') || '<span class="hint">没有可选的手牌</span>';
    } else if (pd.kind === 'cell') {
      el.pendingList.innerHTML = '<span class="hint">点击棋盘任意交叉点，选 5×5 的中心</span>';
    } else {
      el.pendingList.innerHTML = '<span class="hint">点击棋盘上虚线圈出的棋子</span>';
    }
    el.pendingConfirm.disabled = selection.length < pd.min || selection.length > pd.max;
  } else {
    el.pendingbar.hidden = true;
  }

  const wv = snap.window;
  if (wv && wv.you && !snap.pending && snap.oppConnected) {
    el.windowbar.hidden = false;
    el.windowPrompt.textContent = `${wv.prompt}，你可以响应`;
    el.windowList.innerHTML =
      wv.options
        .map((c) => `<button class="card ${c.c}" data-resp="${c.uid}">${c.n}</button>`)
        .join('') || '<span class="hint">手里没有能响应的术牌</span>';
  } else {
    el.windowbar.hidden = true;
  }

  el.restart.hidden = !(snap.phase === 'over' && (snap.isHost ?? snap.side === 0));
  el.again.hidden = el.restart.hidden;
  el.waiting.hidden = snap.oppConnected;
  if (!snap.oppConnected) {
    el.waitingText.textContent = snap.waiting ? '把链接发给朋友，等他进房间' : '对手已掉线，等待重连…';
  }

  const rows = logRowsHtml(snap);
  el.log.innerHTML = rows;
  el.log.scrollTop = el.log.scrollHeight;
  if (modalKind === 'log' && !el.modal.hidden) {
    el.modalBody.innerHTML = `<div class="log log-overlay">${rows}</div>`;
    el.modalBody.scrollTop = el.modalBody.scrollHeight;
  }

  if (snap.phase === 'over' && snap.winner !== null) {
    el.banner.classList.add('show');
    el.bannerTitle.textContent = snap.winner === 'draw' ? '平局' : `${sideName(snap.winner)}胜`;
    el.bannerSub.textContent = snap.winner === 'draw' ? '棋盘已满' : '十字连线成立，且未被术牌阻止';
  } else {
    el.banner.classList.remove('show');
  }

  const hdHint = handDiscardInfo();
  if (hdHint) {
    el.discardNotice.hidden = false;
    el.discardNotice.classList.toggle('give', hdHint.mode === 'give');
    el.discardLabel.textContent = hdHint.label;
    el.discardReason.textContent = `${hdHint.reason}，还需 ${hdHint.remain} 张`;
  } else {
    el.discardNotice.hidden = true;
  }
  const hint = hdHint
    ? `${hdHint.reason}，再点一次${hdHint.verb}（还需 ${hdHint.remain} 张）`
    : !snap.oppConnected
    ? snap.waiting
      ? TRANSPORT === 'peer'
        ? '把链接发给朋友；直连房间需要房主一直开着页面'
        : '把链接发给朋友，等他进房间'
      : '对手已掉线，对局暂停，等他重连'
    : snap.window
      ? snap.window.you
        ? '轮到你用术牌响应'
        : '等对手响应'
      : snap.pending
        ? snap.pending.you
          ? snap.pending.prompt
          : '等对手选择目标'
        : snap.phase === 'over'
          ? ''
          : snap.phase === 'play'
            ? yours
              ? '出牌阶段：打出一张牌或摸一张牌后，才能进入落子'
              : '等对手出牌'
            : myTurn()
              ? '轮到你：点击交叉点落子'
              : '等对手落子';
  el.hint.textContent = hint;

  // 顶部临时提示：开局先报阵营，之后把新增记录合并显示（最多两条）
  const logLen = snap.log.length;
  const startedAt = snap.startedAt ?? 0;
  const prevCount = lastLogCount;
  if (isMobileView() && startedAt && !snap.waiting && startedAt !== lastStartedAt) {
    showTopBanner(`本局你是${PLAYER_NAMES[snap.side]}${snap.current === snap.side ? '，你先手' : ''}`);
    lastStartedAt = startedAt;
  } else if (isMobileView() && snap.code === lastRoomCode && logLen > prevCount) {
    const fresh = snap.log
      .slice(prevCount)
      .slice(-2)
      .map((e) => (e.player !== undefined ? `${PLAYER_NAMES[e.player]} · ${e.text}` : e.text));
    showTopBanner(fresh.join('；'));
  }
  lastLogCount = logLen;
  lastRoomCode = snap.code;

  if (popUid !== null && !snap.you.some((c) => c.uid === popUid)) hideCardPop();
  relayout();
}

function boardPos(ev: MouseEvent): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  const sx = ((ev.clientX - rect.left) / rect.width) * VIEW;
  const sy = ((ev.clientY - rect.top) / rect.height) * VIEW;
  const x = Math.round((sx - PAD) / cell);
  const y = Math.round((sy - PAD) / cell);
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return null;
  if (Math.hypot(sx - px(x), sy - px(y)) > cell * 0.45) return null;
  return { x, y };
}

canvas.addEventListener('mousemove', (ev) => {
  const pos = boardPos(ev);
  if ((hover?.x ?? -1) === (pos?.x ?? -1) && (hover?.y ?? -1) === (pos?.y ?? -1)) return;
  hover = pos;
  drawBoard();
});

canvas.addEventListener('mouseleave', () => {
  hover = null;
  drawBoard();
});

canvas.addEventListener('click', (ev) => {
  hideCardPop();
  const pos = boardPos(ev);
  if (!pos) return;

  const pd = snap?.pending;
  if (pd && pd.you && (pd.kind === 'enemyStones' || pd.kind === 'ownStones')) {
    if (!pd.stones.some((s) => s.x === pos.x && s.y === pos.y)) return;
    const k = stoneKey(pos.x, pos.y);
    const i = selection.indexOf(k);
    if (i >= 0) selection.splice(i, 1);
    else if (selection.length < pd.max) selection.push(k);
    render();
    return;
  }

  if (pd && pd.you && pd.kind === 'cell') {
    selection = [stoneKey(pos.x, pos.y)];
    render();
    return;
  }

  if (!myTurn() || stoneAt(pos.x, pos.y) !== null) return;
  room?.place(pos.x, pos.y);
});

// ---------- 连接与大厅 ----------

function connect(): RoomClient {
  room?.close();
  snap = null;
  room = createRoomClient(TRANSPORT, {
    onState(state) {
      snap = state;
      if (state.token) localStorage.setItem(`cc-seat-${state.code}`, state.token);
      resetBusy();
      el.lobby.classList.add('hidden');
      render();
    },
    onError(msg) {
      resetBusy();
      if (!msg) return;
      showToast(msg);
      if (!el.lobby.classList.contains('hidden')) el.lobbyErr.textContent = msg;
    },
    onClose(msg) {
      resetBusy();
      // 主动点「离开」时不要弹任何提示
      if (leavingRoom) return;
      showToast(msg);
    },
  });
  return room;
}

function createRoom(): void {
  el.lobbyErr.textContent = '';
  setBusy('create', '创建中…');
  connect().create();
}

function joinRoom(code: string): void {
  if (code.length < 4) {
    el.lobbyErr.textContent = '房间码是 4 位，例如 K7QM';
    showToast('房间码是 4 位');
    el.codeInput.focus();
    return;
  }
  el.lobbyErr.textContent = '';
  setBusy('join', '加入中…');
  const token = localStorage.getItem(`cc-seat-${code}`) ?? undefined;
  connect().join(code, token);
}

function setBusy(which: 'join' | 'create', text: string): void {
  const btn = which === 'join' ? el.joinBtn : el.createBtn;
  btn.disabled = true;
  btn.textContent = text;
  window.setTimeout(() => resetBusy(), 6000);
}

function resetBusy(): void {
  el.joinBtn.disabled = false;
  el.joinBtn.textContent = '加入';
  el.createBtn.disabled = false;
  el.createBtn.textContent = '创建房间';
}

document.querySelector('#create')!.addEventListener('click', createRoom);
document.querySelector('#join')!.addEventListener('click', () => joinRoom(el.codeInput.value.trim().toUpperCase()));
el.codeInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') joinRoom(el.codeInput.value.trim().toUpperCase());
});
document.querySelector('#leave')!.addEventListener('click', () => {
  leavingRoom = true;
  room?.close();
  location.href = location.origin + location.pathname;
});
el.restart.addEventListener('click', () => room?.restart());
el.again.addEventListener('click', () => room?.restart());

// 手牌：第一次点看效果，第二次点才打出；响应窗口期间直接出高亮的术牌
el.handStrip.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-uid]');
  if (!btn || !snap) return;
  const uid = Number(btn.dataset.uid);

  const hd = handDiscardInfo();
  if (hd) {
    if (!hd.set.has(uid)) {
      showToast('这张牌不能弃');
      return;
    }
    if (previewUid === uid) {
      previewUid = null;
      hideCardPop();
      room?.choose([uid]);
      return;
    }
    previewUid = uid;
    if (isMobileView()) showCardPop(uid);
    render();
    return;
  }

  if (snap.pending) {
    showToast('请先在下方完成选择');
    return;
  }

  // 手机端：点一下弹小窗，再点同一张才打出
  if (isMobileView() && !(snap.window && snap.window.you)) {
    if (popUid === uid) {
      const card = snap.you.find((c) => c.uid === uid);
      hideCardPop();
      if (!snap.oppConnected) {
        showToast('对手已掉线，对局暂停');
        return;
      }
      if (card?.ok) room?.playCard(uid);
      else showToast('现在还不能出这张牌');
      return;
    }
    showCardPop(uid);
    return;
  }

  if (snap.window && snap.window.you) {
    if (!snap.oppConnected) {
      showToast('对手已掉线，对局暂停');
      return;
    }
    if (snap.window.options.some((o) => o.uid === uid)) {
      room?.respond(uid);
      return;
    }
    showToast('响应阶段只能打出高亮的术牌');
    return;
  }

  if (previewUid !== uid) {
    previewUid = uid;
    render();
    return;
  }
  const card = snap.you.find((c) => c.uid === uid);
  previewUid = null;
  if (!snap.oppConnected) {
    showToast('对手已掉线，对局暂停');
    render();
    return;
  }
  if (!card || !card.ok) {
    showToast('现在还不能出这张牌');
    render();
    return;
  }
  room?.playCard(uid);
  render();
});
el.btnDraw.addEventListener('click', () => room?.draw());
el.btnEnd.addEventListener('click', () => room?.endPlay());

el.pendingList.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-sel]');
  const pd = snap?.pending;
  if (!btn || !pd) return;
  const uid = Number(btn.dataset.sel);
  const i = selection.indexOf(uid);
  if (i >= 0) selection.splice(i, 1);
  else if (selection.length < pd.max) selection.push(uid);
  render();
});

el.pendingConfirm.addEventListener('click', () => {
  const pd = snap?.pending;
  if (!pd) return;
  if (selection.length < pd.min || selection.length > pd.max) return;
  room?.choose([...selection]);
});

el.windowList.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-resp]');
  if (!btn) return;
  room?.respond(Number(btn.dataset.resp));
});
el.windowPass.addEventListener('click', () => room?.respond(null));

function copyText(text: string, okMsg: string): void {
  const fallback = (): void => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    showToast(ok ? okMsg : '复制失败，请手动选中复制');
  };

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(
      () => showToast(okMsg),
      () => fallback(),
    );
  } else {
    // 局域网用 http 打开时没有安全上下文，走旧接口
    fallback();
  }
}

function copyLink(): void {
  const link = shareLink();
  if (link) copyText(link, '链接已复制');
}
document.querySelector('#copy-waiting')!.addEventListener('click', copyLink);

setupCanvas();

// ---------- 规则 / 图鉴 ----------

function openGuide(kind: 'rules' | 'cards'): void {
  modalKind = kind;
  el.modalTitle.textContent = kind === 'rules' ? '规则说明' : '卡牌图鉴';
  el.modalBody.innerHTML = kind === 'rules' ? renderRulesHtml() : renderCardsHtml();
  if (kind === 'cards') bindCodexTabs();
  el.modal.hidden = false;
  el.modalBody.scrollTop = 0;
}

/** 图鉴分类：全部 / 术 / 义 / 贪。 */
function bindCodexTabs(): void {
  const tabs = Array.from(el.modalBody.querySelectorAll<HTMLButtonElement>('.codex-tab'));
  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.cat ?? 'all';
      tabs.forEach((b) => b.classList.toggle('active', b === btn));
      el.modalBody.querySelectorAll<HTMLElement>('.codex-group').forEach((g) => {
        g.hidden = cat !== 'all' && g.dataset.cat !== cat;
      });
      el.modalBody.scrollTop = 0;
    });
  });
}

function openLog(): void {
  modalKind = 'log';
  el.modalTitle.textContent = '对局记录';
  el.modalBody.innerHTML = snap ? `<div class="log log-overlay">${logRowsHtml(snap)}</div>` : '<p class="hint">还没有记录</p>';
  el.modal.hidden = false;
  el.modalBody.scrollTop = el.modalBody.scrollHeight;
}

function closeGuide(): void {
  modalKind = null;
  el.modal.hidden = true;
}

function openCardDetail(id: string, playUid?: number): void {
  modalKind = 'card';
  const def = CARD_BY_ID[id];
  if (!def) return;
  el.modalTitle.textContent = '卡牌介绍';
  el.modalBody.innerHTML = `
    <div class="card-detail">
      <img src="${cardImage(def.id)}" alt="${escapeHtml(def.name)}" />
      <div class="card-detail-body">
        <h4>${escapeHtml(def.name)}</h4>
        <p class="cat ${def.category}">${CATEGORY_NAMES[def.category]}牌 · 牌堆 ${def.copies} 张</p>
        <p>${escapeHtml(def.text)}</p>
        ${playUid !== undefined ? `<button class="primary play-from-detail" data-play-uid="${playUid}">打出这张牌</button>` : ''}
      </div>
    </div>`;
  el.modal.hidden = false;
  el.modalBody.scrollTop = 0;
}

el.log.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-card-id]');
  const id = btn?.dataset.cardId;
  if (id) openCardDetail(id);
  const play = (ev.target as HTMLElement).closest<HTMLElement>('[data-play-uid]');
  if (play?.dataset.playUid) {
    room?.playCard(Number(play.dataset.playUid));
    closeGuide();
  }
});

// 对手面板里已知的牌也能点开看效果
el.oppInfo.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-card-id]');
  if (btn?.dataset.cardId) openCardDetail(btn.dataset.cardId);
});

document.querySelector('#m-log')!.addEventListener('click', openLog);
document.querySelector('#m-rules')!.addEventListener('click', () => openGuide('rules'));
document.querySelector('#m-cards')!.addEventListener('click', () => openGuide('cards'));

el.popPlay.addEventListener('click', () => {
  const uid = Number(el.popPlay.dataset.uid);
  if (!Number.isFinite(uid)) return;
  hideCardPop();
  previewUid = null;
  const hd = handDiscardInfo();
  if (hd && hd.set.has(uid)) room?.choose([uid]);
  else room?.playCard(uid);
});
document.querySelector('#pop-close')!.addEventListener('click', hideCardPop);

window.addEventListener('resize', () => {
  layoutMobile();
  layoutHandOverlap();
});
window.addEventListener('orientationchange', () => {
  window.setTimeout(() => {
    layoutMobile();
    layoutHandOverlap();
  }, 200);
});

el.modalBody.addEventListener('click', (ev) => {
  const play = (ev.target as HTMLElement).closest<HTMLElement>('[data-play-uid]');
  if (play?.dataset.playUid) {
    room?.playCard(Number(play.dataset.playUid));
    closeGuide();
    return;
  }
  const link = (ev.target as HTMLElement).closest<HTMLElement>('[data-card-id]');
  if (link?.dataset.cardId) openCardDetail(link.dataset.cardId);
});

document.querySelector('#lobby-rules')!.addEventListener('click', () => openGuide('rules'));
document.querySelector('#lobby-cards')!.addEventListener('click', () => openGuide('cards'));
document.querySelector('#hud-rules')!.addEventListener('click', () => openGuide('rules'));
document.querySelector('#hud-cards')!.addEventListener('click', () => openGuide('cards'));
document.querySelector('#modal-close')!.addEventListener('click', closeGuide);
el.modal.addEventListener('click', (ev) => {
  if (ev.target === el.modal) closeGuide();
});
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && !el.modal.hidden) closeGuide();
});

const guideParam = new URLSearchParams(location.search).get('guide');
if (guideParam === 'rules' || guideParam === 'cards') {
  el.lobby.classList.add('hidden');
  openGuide(guideParam);
}
const params = new URLSearchParams(location.search);
const roomParam = params.get('room');
if (roomParam) {
  el.lobby.classList.add('hidden');
  joinRoom(roomParam.trim().toUpperCase());
} else {
  render();
}

// 调试用：?auto=create 自动建房。纯静态（P2P）模式下能验证信令是否连通。
if (params.has('auto') && !roomParam) createRoom();
