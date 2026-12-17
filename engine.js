/* 올인 라운지 - 포커 엔진: 텍사스 홀덤 · 파이브카드 드로우 · 세븐포커 (순수 로직, 브라우저/Node 공용) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RANKS = '23456789TJQKA';
  const SUITS = 'shdc';
  const MAX_SEATS = 9;
  const MAX_BUYIN = 2000; // 앉을 때 들고 올 수 있는 칩 한도
  const RANK_KO = { 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

  function rankVal(c) { return RANKS.indexOf(c[0]) + 2; }

  function newDeck() {
    const d = [];
    for (const r of RANKS) for (const s of SUITS) d.push(r + s);
    return d;
  }

  function randInt(n) {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const a = new Uint32Array(1);
      const lim = Math.floor(0x100000000 / n) * n;
      do { crypto.getRandomValues(a); } while (a[0] >= lim);
      return a[0] % n;
    }
    return Math.floor(Math.random() * n);
  }

  function shuffle(arr, rnd) {
    const r = rnd || randInt;
    for (let i = arr.length - 1; i > 0; i--) {
      const j = r(i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /* ---------- 족보 판정 ---------- */
  // 5장 평가: [카테고리(0~8), 타이브레이커...]
  function eval5(cards) {
    const vals = cards.map(rankVal).sort((a, b) => b - a);
    const suits = cards.map(c => c[1]);
    const flush = suits.every(s => s === suits[0]);
    const uniq = [...new Set(vals)];
    let straightHigh = 0;
    if (uniq.length === 5) {
      if (vals[0] - vals[4] === 4) straightHigh = vals[0];
      else if (vals[0] === 14 && vals[1] === 5) straightHigh = 5; // A-2-3-4-5
    }
    const cnt = {};
    vals.forEach(v => { cnt[v] = (cnt[v] || 0) + 1; });
    const groups = Object.keys(cnt).map(Number).sort((a, b) => cnt[b] - cnt[a] || b - a);
    const shape = groups.map(g => cnt[g]).join('');
    if (straightHigh && flush) return [8, straightHigh];
    if (shape === '41') return [7, ...groups];
    if (shape === '32') return [6, ...groups];
    if (flush) return [5, ...vals];
    if (straightHigh) return [4, straightHigh];
    if (shape === '311') return [3, ...groups];
    if (shape === '221') return [2, ...groups];
    if (shape === '2111') return [1, ...groups];
    return [0, ...vals];
  }

  function cmpScore(a, b) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  }

  function best5(cards) {
    let best = null, bestCards = null;
    const n = cards.length;
    const idx = [0, 1, 2, 3, 4];
    function rec(start, depth, pick) {
      if (depth === 5) {
        const cs = pick.map(i => cards[i]);
        const sc = eval5(cs);
        if (!best || cmpScore(sc, best) > 0) { best = sc; bestCards = cs; }
        return;
      }
      for (let i = start; i <= n - (5 - depth); i++) { pick[depth] = i; rec(i + 1, depth + 1, pick); }
    }
    if (n < 5) return null;
    rec(0, 0, idx.slice());
    // 정렬: 족보 구성 카드가 앞으로
    const sorted = sortForDisplay(bestCards, best);
    return { score: best, cards: sorted, name: handName(best) };
  }

  function sortForDisplay(cards, score) {
    const cnt = {};
    cards.forEach(c => { const v = rankVal(c); cnt[v] = (cnt[v] || 0) + 1; });
    const arr = cards.slice().sort((a, b) => {
      const va = rankVal(a), vb = rankVal(b);
      return (cnt[vb] - cnt[va]) || (vb - va);
    });
    if ((score[0] === 4 || score[0] === 8) && score[1] === 5) {
      // 휠 스트레이트: A를 뒤로
      arr.push(arr.shift());
    }
    return arr;
  }

  const CAT_KO = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시'];
  function handName(score) {
    const r = v => RANK_KO[v];
    const c = score[0];
    switch (c) {
      case 8: return score[1] === 14 ? '로열 스트레이트 플러시' : `스트레이트 플러시 (${r(score[1])} 하이)`;
      case 7: return `포카드 (${r(score[1])})`;
      case 6: return `풀하우스 (${r(score[1])} / ${r(score[2])})`;
      case 5: return `플러시 (${r(score[1])} 하이)`;
      case 4: return `스트레이트 (${r(score[1])} 하이)`;
      case 3: return `트리플 (${r(score[1])})`;
      case 2: return `투페어 (${r(score[1])}, ${r(score[2])})`;
      case 1: return `원페어 (${r(score[1])})`;
      default: return `하이카드 (${r(score[1])})`;
    }
  }

  /* ---------- 카드 숨김 (가벼운 난독화) ---------- */
  function keyStream(key, n) {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
    const out = [];
    for (let i = 0; i < n; i++) { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; out.push(h & 255); }
    return out;
  }
  function hide(cards, key) {
    const s = cards.join('');
    const ks = keyStream(key, s.length);
    let o = '';
    for (let i = 0; i < s.length; i++) o += String.fromCharCode(s.charCodeAt(i) ^ ks[i]);
    return (typeof btoa !== 'undefined' ? btoa(o) : Buffer.from(o, 'binary').toString('base64'));
  }
  function reveal(str, key) {
    if (!str) return [];
    const o = (typeof atob !== 'undefined' ? atob(str) : Buffer.from(str, 'base64').toString('binary'));
    const ks = keyStream(key, o.length);
    let s = '';
    for (let i = 0; i < o.length; i++) s += String.fromCharCode(o.charCodeAt(i) ^ ks[i]);
    const out = [];
    for (let i = 0; i < s.length; i += 2) out.push(s.substr(i, 2));
    return out;
  }
  function holeKey(s, pid) { return s.code + ':' + s.handNo + ':' + pid; }
  function deckKey(s) { return s.code + ':deck:' + s.handNo; }
  function getHole(s, pid) { return reveal(s.holes && s.holes[pid], holeKey(s, pid)); }
  function getDeck(s) { return reveal(s.deck, deckKey(s)); }
  function setDeck(s, d) { s.deck = hide(d, deckKey(s)); }
  function getMuck(s) { return reveal(s.muck, deckKey(s) + ':m'); }
  function setMuck(s, d) { s.muck = hide(d, deckKey(s) + ':m'); }

  /* ---------- 게임 종류 ---------- */
  const GAMES = { holdem: '텍사스 홀덤', draw: '파이브카드 드로우', seven: '세븐포커' };
  function gameOf(s) { return GAMES[s.game] ? s.game : 'holdem'; }
  function isBetting(s) { return !['waiting', 'result', 'draw', 'open'].includes(s.phase); }
  const PHASE_KO = { waiting: '대기 중', result: '결과', preflop: '프리플랍', flop: '플랍', turn: '턴', river: '리버',
    bet1: '첫 베팅', draw: '카드 교환', bet2: '마지막 베팅', open: '오픈 카드 선택', st3: '3구', st4: '4구', st5: '5구', st6: '6구', st7: '히든' };
  function phaseName(s) { return PHASE_KO[s.phase] || s.phase; }
  // 내 패 전체: 손에 든 카드 + 오픈 카드 + 공용 카드
  function allCards(s, pid, hole) { return (hole || getHole(s, pid)).concat((s.ups && s.ups[pid]) || [], s.board || []); }
  // 5장 미만(오픈 카드 등)의 세기: 페어/트리플/포카드만 따짐
  function partScore(cards) {
    const cnt = {};
    cards.forEach(c => { const v = rankVal(c); cnt[v] = (cnt[v] || 0) + 1; });
    const groups = Object.keys(cnt).map(Number).sort((a, b) => cnt[b] - cnt[a] || b - a);
    const shape = groups.map(g => cnt[g]).join('');
    const cat = shape[0] === '4' ? 7 : shape[0] === '3' ? 3 : shape.startsWith('22') ? 2 : shape[0] === '2' ? 1 : 0;
    return [cat, ...groups];
  }
  // 세븐포커: 처음 3장 중 오픈할 카드 고르기 (페어는 숨기고, 아니면 가장 낮은 카드를 보여줌)
  function pickOpen(hole) {
    const vals = hole.map(rankVal);
    for (let i = 0; i < hole.length; i++) {
      const rest = vals.filter((_, j) => j !== i);
      if (rest.length === 2 && rest[0] === rest[1] && vals[i] !== rest[0]) return i;
    }
    return vals.indexOf(Math.min(...vals));
  }

  /* ---------- 상태 ---------- */
  function newState(code, settings) {
    return {
      v: 1, ver: 1, code,
      settings: Object.assign({ sb: 10, bb: 20, stack: 2000, turnSecs: 30, game: 'holdem' }, settings || {}),
      players: [], bank: {},
      phase: 'waiting', handNo: 0, dealerSeat: -1,
      game: 'holdem', board: [], deck: '', muck: '', holes: {}, shown: {}, ups: {},
      curBet: 0, minRaise: 0, turn: null, turnSeq: 0,
      lastAction: null, result: null, runout: false, autoNext: false,
      log: []
    };
  }

  function player(s, pid) { return s.players.find(p => p.pid === pid); }
  function bySeat(s) { return s.players.slice().sort((a, b) => a.seat - b.seat); }
  function freeSeats(s) {
    const used = new Set(s.players.map(p => p.seat));
    const out = [];
    for (let i = 0; i < MAX_SEATS; i++) if (!used.has(i)) out.push(i);
    return out;
  }
  function eligible(p) { return p.stack > 0 && !p.sitOut && !p.away; }
  function inHandPlayers(s) { return bySeat(s).filter(p => p.inHand); }
  function live(s) { return inHandPlayers(s).filter(p => !p.folded); }
  function canAct(p) { return p.inHand && !p.folded && !p.allin; }
  function potTotal(s) { return s.players.reduce((a, p) => a + (p.total || 0), 0) + (s.deadPot || 0); }

  // seat 순서상 from 다음 사람 중 조건 만족
  function nextSeat(s, fromSeat, pred) {
    const ps = bySeat(s);
    if (!ps.length) return null;
    for (let k = 1; k <= MAX_SEATS; k++) {
      const seat = (fromSeat + k) % MAX_SEATS;
      const p = ps.find(x => x.seat === seat);
      if (p && pred(p)) return p;
    }
    return null;
  }

  function addPlayer(s, pid, name, seat, stack) {
    if (player(s, pid)) { const p = player(s, pid); p.name = name || p.name; return { ok: true }; }
    const free = freeSeats(s);
    if (!free.length) return { ok: false, err: '자리가 꽉 찼어요' };
    if (seat == null || !free.includes(seat)) seat = free[0];
    // 들고 올 칩: 방의 시작 칩. 가진 칩(뱅크)이 그보다 적으면 가진 만큼만 들고 온다.
    const have = Math.floor(Number(stack) || 0);
    const buyin = have > 0 ? Math.min(s.settings.stack, have) : s.settings.stack;
    s.players.push({
      pid, name: String(name || '플레이어').slice(0, 12), seat,
      stack: buyin, buyin,
      rebuys: 0,
      bet: 0, total: 0, folded: false, allin: false, inHand: false, acted: false,
      sitOut: false, away: false
    });
    return { ok: true };
  }

  function removePlayer(s, pid) {
    const p = player(s, pid);
    if (!p) return { ok: false, err: '없는 플레이어' };
    const seat = p.seat;
    if (p.inHand && !p.folded && s.phase !== 'waiting' && s.phase !== 'result') {
      // 핸드 중이면 폴드 처리 후 제거
      if (s.turn === pid && isBetting(s)) applyAction(s, pid, { type: 'fold' });
      else { p.folded = true; checkHandEnd(s); }
    }
    const prevNet = (s.bank[pid] && s.bank[pid].net) || 0;
    s.bank[pid] = { name: p.name, bot: !!p.bot, net: prevNet + p.stack - (p.buyin || s.settings.stack) - s.settings.stack * (p.rebuys || 0) };
    // 이미 낸 칩은 팟에 남김
    if (p.inHand && s.phase !== 'waiting' && s.phase !== 'result') {
      s.deadPot = (s.deadPot || 0) + p.total;
      s.deadContrib = s.deadContrib || [];
      s.deadContrib.push({ pid: p.pid, name: p.name, total: p.total });
    }
    s.players = s.players.filter(x => x.pid !== pid);
    if (s.turn === pid) advanceTurn(s, seat);
    else if (s.phase === 'open') checkOpenDone(s);
    return { ok: true };
  }

  function canStart(s) { return s.players.filter(eligible).length >= 2; }

  function startHand(s, rnd) {
    const ps = bySeat(s).filter(eligible);
    if (ps.length < 2) { s.phase = 'waiting'; s.turn = null; return { ok: false, err: '참가자가 2명 이상 필요해요' }; }
    s.handNo += 1;
    s.game = GAMES[s.settings.game] ? s.settings.game : 'holdem';
    const g = s.game;
    s.result = null; s.board = []; s.holes = {}; s.shown = {}; s.ups = {}; s.muck = ''; s.runout = false;
    s.deadPot = 0; s.deadContrib = [];
    s.log = [];
    s.players.forEach(p => {
      p.bet = 0; p.total = 0; p.folded = false; p.allin = false; p.acted = false;
      p.inHand = eligible(p); p.startStack = p.stack; p.drew = null; p.opened = false;
    });
    // 딜러 버튼 이동
    const d = nextSeat(s, s.dealerSeat < 0 ? MAX_SEATS - 1 : s.dealerSeat, p => p.inHand);
    s.dealerSeat = d.seat;
    const deck = shuffle(newDeck(), rnd);
    // 홀카드
    const order = [];
    let cur = d;
    for (let i = 0; i < ps.length; i++) { cur = nextSeat(s, cur.seat, p => p.inHand); order.push(cur); }
    const hands = {};
    const nCards = g === 'draw' ? 5 : g === 'seven' ? 3 : 2;
    order.forEach(p => { hands[p.pid] = []; });
    for (let i = 0; i < nCards; i++) order.forEach(p => { hands[p.pid].push(deck.pop()); });
    Object.keys(hands).forEach(pid => { s.holes[pid] = hide(hands[pid], holeKey(s, pid)); });
    setDeck(s, deck);
    s.lastAction = null;
    s.autoNext = true;
    addLog(s, `#${s.handNo} 핸드 시작 · ${GAMES[g]} · 딜러 ${d.name}`);
    if (g === 'seven') {
      // 세븐포커: 모두 앤티를 내고, 3장 중 1장을 골라 오픈한 뒤 베팅 시작
      ps.forEach(p => postBlind(s, p, s.settings.sb));
      s.players.forEach(p => { p.bet = 0; });
      s.sbSeat = -1; s.bbSeat = -1;
      s.curBet = 0; s.minRaise = s.settings.bb;
      s.phase = 'open';
      s.turn = null; s.turnSeq = (s.turnSeq || 0) + 1;
      return { ok: true };
    }
    // 블라인드
    let sbP, bbP;
    if (ps.length === 2) { sbP = d; bbP = nextSeat(s, d.seat, p => p.inHand); }
    else { sbP = nextSeat(s, d.seat, p => p.inHand); bbP = nextSeat(s, sbP.seat, p => p.inHand); }
    postBlind(s, sbP, s.settings.sb);
    postBlind(s, bbP, s.settings.bb);
    s.sbSeat = sbP.seat; s.bbSeat = bbP.seat;
    s.curBet = s.settings.bb;
    s.minRaise = s.settings.bb;
    s.phase = g === 'draw' ? 'bet1' : 'preflop';
    const first = nextSeat(s, bbP.seat, canAct);
    setTurn(s, first);
    // 모두 올인 등으로 액션할 사람이 없거나 1명뿐이고 콜할 필요가 없으면
    if (!first || needsNoAction(s)) beginRunoutOrNext(s);
    return { ok: true };
  }

  function postBlind(s, p, amt) {
    const a = Math.min(amt, p.stack);
    p.stack -= a; p.bet += a; p.total += a;
    if (p.stack === 0) p.allin = true;
  }

  function setTurn(s, p) {
    s.turn = p ? p.pid : null;
    s.turnSeq = (s.turnSeq || 0) + 1;
  }

  function addLog(s, text) { s.log.push(text); if (s.log.length > 60) s.log.shift(); }

  function legal(s, pid) {
    const p = player(s, pid);
    if (!p || s.turn !== pid || !canAct(p) || !isBetting(s)) return null;
    const toCall = Math.min(s.curBet - p.bet, p.stack);
    const maxTo = p.bet + p.stack;
    let minTo = s.curBet + s.minRaise;
    if (s.curBet === 0) minTo = Math.max(s.settings.bb, s.minRaise);
    const othersCanAct = s.players.some(o => o.pid !== pid && canAct(o));
    const canRaise = maxTo > s.curBet && (othersCanAct || false) && !(p.acted && p.bet >= s.curBet);
    return {
      toCall, canCheck: toCall === 0, curBet: s.curBet,
      minTo: Math.min(minTo, maxTo), maxTo, canRaise, bet: p.bet, stack: p.stack,
      pot: potTotal(s)
    };
  }

  const fmt = n => Number(n).toLocaleString('ko-KR');

  function applyAction(s, pid, a) {
    const p = player(s, pid);
    if (!p) return { ok: false, err: '플레이어가 아니에요' };
    if (s.turn !== pid) return { ok: false, err: '내 차례가 아니에요' };
    const L = legal(s, pid);
    if (!L) return { ok: false, err: '지금은 할 수 없어요' };
    let text;
    switch (a.type) {
      case 'fold':
        p.folded = true; text = '폴드'; break;
      case 'check':
        if (!L.canCheck) return { ok: false, err: '체크할 수 없어요' };
        text = '체크'; break;
      case 'call': {
        const amt = L.toCall;
        if (amt <= 0) { text = '체크'; break; }
        p.stack -= amt; p.bet += amt; p.total += amt;
        if (p.stack === 0) { p.allin = true; text = `콜 ${fmt(amt)} (올인)`; } else text = `콜 ${fmt(amt)}`;
        break;
      }
      case 'raise':
      case 'allin': {
        let to = a.type === 'allin' ? L.maxTo : Math.floor(Number(a.to) || 0);
        if (to > L.maxTo) to = L.maxTo;
        if (to <= s.curBet) {
          // 올인인데 콜 금액 이하 → 콜 처리
          if (a.type === 'allin') return applyAction(s, pid, { type: 'call' });
          return { ok: false, err: '금액이 너무 적어요' };
        }
        if (!L.canRaise) return { ok: false, err: '레이즈할 수 없어요' };
        if (to < L.minTo && to !== L.maxTo) return { ok: false, err: `최소 ${fmt(L.minTo)}까지 올려야 해요` };
        const amt = to - p.bet;
        const raiseSize = to - s.curBet;
        const wasBet = s.curBet === 0;
        p.stack -= amt; p.bet = to; p.total += amt;
        if (raiseSize >= s.minRaise) {
          s.minRaise = raiseSize;
          // 풀 레이즈: 모두 다시 액션
          s.players.forEach(o => { if (o.pid !== pid) o.acted = false; });
        }
        s.curBet = to;
        if (p.stack === 0) { p.allin = true; text = `올인 ${fmt(to)}`; }
        else text = (wasBet ? '벳 ' : '레이즈 ') + fmt(to);
        break;
      }
      default: return { ok: false, err: '알 수 없는 액션' };
    }
    p.acted = true;
    s.lastAction = { pid, text, seq: (s.lastAction ? s.lastAction.seq : 0) + 1 };
    addLog(s, `${p.name}: ${text}`);
    if (!checkHandEnd(s)) advanceTurn(s);
    return { ok: true };
  }

  function needsNoAction(s) {
    const actors = s.players.filter(canAct);
    if (actors.length === 0) return true;
    if (actors.length === 1) return actors[0].bet >= s.curBet; // 상대가 모두 올인 & 이미 맞춤
    return false;
  }

  function roundDone(s) {
    const actors = s.players.filter(canAct);
    return actors.every(p => p.acted && p.bet === s.curBet);
  }

  function advanceTurn(s, fromSeatHint) {
    if (s.phase === 'waiting' || s.phase === 'result' || s.runout) return;
    if (live(s).length <= 1) { checkHandEnd(s); return; }
    if (s.phase === 'open') { checkOpenDone(s); return; }
    if (s.phase === 'draw') { advanceDraw(s, fromSeatHint != null ? fromSeatHint : s.dealerSeat); return; }
    if (roundDone(s) || needsNoAction(s) && roundDone(s)) { nextStreet(s); return; }
    const cur = player(s, s.turn);
    const fromSeat = cur ? cur.seat : (fromSeatHint != null ? fromSeatHint : s.dealerSeat);
    const nxt = nextSeat(s, fromSeat, o => canAct(o) && (!o.acted || o.bet < s.curBet));
    if (!nxt) { nextStreet(s); return; }
    setTurn(s, nxt);
  }

  function checkHandEnd(s) {
    const l = live(s);
    if (l.length === 1 && s.phase !== 'result') {
      settle(s, false);
      return true;
    }
    return false;
  }

  function collectBets(s) {
    s.players.forEach(p => { p.bet = 0; p.acted = false; });
    s.curBet = 0; s.minRaise = s.settings.bb;
  }

  function lastStreet(s) {
    const g = gameOf(s);
    if (g === 'draw') return s.phase === 'bet2';
    if (g === 'seven') return s.phase === 'st7';
    return s.board.length === 5;
  }

  // 딜러 왼쪽부터 자리 순서
  function fromDealer(s, list) {
    return list.slice().sort((a, b) => ((a.seat - s.dealerSeat + MAX_SEATS - 1) % MAX_SEATS) - ((b.seat - s.dealerSeat + MAX_SEATS - 1) % MAX_SEATS));
  }

  function dealStreet(s) {
    const deck = getDeck(s);
    if (gameOf(s) === 'seven') {
      const nxt = { st3: 'st4', st4: 'st5', st5: 'st6', st6: 'st7' }[s.phase];
      const ls = fromDealer(s, live(s));
      // 카드가 모자라면 공용 카드 1장을 가운데에 깐다 (6구에서는 마지막 카드용으로 1장은 남겨 둠)
      const needCards = ls.length + (nxt === 'st6' ? 1 : 0);
      if (deck.length < needCards) {
        if (deck.length) s.board.push(deck.pop());
      } else if (nxt === 'st7') {
        ls.forEach(p => {
          const hole = getHole(s, p.pid); hole.push(deck.pop());
          s.holes[p.pid] = hide(hole, holeKey(s, p.pid));
          if (s.shown[p.pid]) s.shown[p.pid] = hole;
        });
      } else {
        ls.forEach(p => { (s.ups[p.pid] = s.ups[p.pid] || []).push(deck.pop()); });
      }
      s.phase = nxt;
      setDeck(s, deck);
      return;
    }
    if (s.board.length === 0) { deck.pop(); s.board.push(deck.pop(), deck.pop(), deck.pop()); s.phase = 'flop'; }
    else if (s.board.length === 3) { deck.pop(); s.board.push(deck.pop()); s.phase = 'turn'; }
    else if (s.board.length === 4) { deck.pop(); s.board.push(deck.pop()); s.phase = 'river'; }
    setDeck(s, deck);
  }

  function streetLog(s) {
    if (gameOf(s) === 'seven') {
      if (s.phase === 'st7') return '── 히든: 마지막 카드는 뒤집어서 받았어요' + (s.board.length ? ' (공용 ' + s.board.join(' ') + ')' : '');
      return `── ${PHASE_KO[s.phase]}: ` + fromDealer(s, live(s)).map(p => `${p.name} ${(s.ups[p.pid] || []).slice(-1).join('')}`).join(' · ');
    }
    return `── ${PHASE_KO[s.phase]}: ${s.board.join(' ')}`;
  }

  // 세븐포커: 오픈 카드가 가장 센 사람(보스)부터 베팅
  function boss(s) {
    const cands = fromDealer(s, s.players.filter(canAct));
    let best = null, bp = null;
    cands.forEach(p => {
      const sc = partScore((s.ups[p.pid] || []));
      if (!best || cmpScore(sc, best) > 0) { best = sc; bp = p; }
    });
    return bp;
  }
  function firstActor(s) { return gameOf(s) === 'seven' ? boss(s) : nextSeat(s, s.dealerSeat, canAct); }

  function nextStreet(s) {
    collectBets(s);
    if (lastStreet(s)) { settle(s, true); return; }
    if (gameOf(s) === 'draw') { beginDraw(s); return; }
    if (needsNoAction(s)) { beginRunoutOrNext(s); return; }
    dealStreet(s);
    addLog(s, streetLog(s));
    if (needsNoAction(s)) { beginRunoutOrNext(s); return; }
    setTurn(s, firstActor(s));
  }

  // 남은 액션이 없으면 카드 공개 후 남은 카드를 차례로 깐다 (리더가 runoutStep 호출)
  function beginRunoutOrNext(s) {
    collectBets(s);
    if (live(s).length <= 1) { checkHandEnd(s); return; }
    if (gameOf(s) === 'draw') {
      // 드로우는 올인이어도 카드 교환은 하고 나서 공개
      if (s.phase === 'bet1') beginDraw(s); else settle(s, true);
      return;
    }
    s.runout = true;
    s.turn = null; s.turnSeq++;
    live(s).forEach(p => { s.shown[p.pid] = getHole(s, p.pid); });
    if (lastStreet(s)) settle(s, true);
  }

  function runoutStep(s) {
    if (!s.runout || s.phase === 'result') return false;
    if (!lastStreet(s)) {
      dealStreet(s);
      addLog(s, streetLog(s));
      return true;
    }
    settle(s, true);
    return true;
  }

  /* ---------- 파이브카드 드로우: 카드 교환 ---------- */
  function beginDraw(s) {
    s.phase = 'draw';
    s.players.forEach(p => { p.drew = null; });
    addLog(s, '── 카드 교환');
    advanceDraw(s, s.dealerSeat);
  }
  function advanceDraw(s, fromSeat) {
    const nxt = nextSeat(s, fromSeat, o => o.inHand && !o.folded && o.drew == null);
    if (nxt) { setTurn(s, nxt); return; }
    // 모두 교환 끝
    if (needsNoAction(s)) { settle(s, true); return; }
    s.phase = 'bet2';
    setTurn(s, nextSeat(s, s.dealerSeat, canAct));
  }
  function applyDraw(s, pid, idx) {
    const p = player(s, pid);
    if (!p || s.phase !== 'draw' || s.turn !== pid) return { ok: false, err: '지금은 교환할 수 없어요' };
    const hole = getHole(s, pid);
    let deck = getDeck(s), muck = getMuck(s);
    let pick = [...new Set((Array.isArray(idx) ? idx : []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < hole.length))];
    pick = pick.slice(0, Math.min(5, deck.length + muck.length));
    const out = pick.map(i => hole[i]);
    const keep = hole.filter((_, i) => !pick.includes(i));
    out.forEach(() => {
      if (!deck.length) { deck = shuffle(muck); muck = []; }
      keep.push(deck.pop());
    });
    muck = muck.concat(out);
    s.holes[pid] = hide(keep, holeKey(s, pid));
    setDeck(s, deck); setMuck(s, muck);
    p.drew = out.length;
    const text = out.length ? `${out.length}장 교환` : '스테이';
    s.lastAction = { pid, text, seq: (s.lastAction ? s.lastAction.seq : 0) + 1 };
    addLog(s, `${p.name}: ${text}`);
    advanceDraw(s, p.seat);
    return { ok: true };
  }

  /* ---------- 세븐포커: 오픈 카드 고르기 ---------- */
  function applyOpen(s, pid, i) {
    const p = player(s, pid);
    if (!p || s.phase !== 'open' || !p.inHand || p.folded || p.opened) return { ok: false, err: '지금은 고를 수 없어요' };
    const hole = getHole(s, pid);
    i = Number(i);
    if (!Number.isInteger(i) || i < 0 || i >= hole.length) i = pickOpen(hole);
    s.ups[pid] = hole.splice(i, 1);
    s.holes[pid] = hide(hole, holeKey(s, pid));
    p.opened = true;
    checkOpenDone(s);
    return { ok: true };
  }
  function autoOpen(s, pred) {
    if (s.phase !== 'open') return false;
    let n = 0;
    live(s).filter(p => !p.opened && (!pred || pred(p))).forEach(p => { if (s.phase === 'open' && applyOpen(s, p.pid, -1).ok) n++; });
    return n > 0;
  }
  function checkOpenDone(s) {
    if (s.phase !== 'open') return;
    const l = live(s);
    if (l.length <= 1) { checkHandEnd(s); return; }
    if (!l.every(p => p.opened)) return;
    s.phase = 'st3';
    addLog(s, '── 3구: ' + fromDealer(s, l).map(p => `${p.name} ${(s.ups[p.pid] || []).join('')}`).join(' · '));
    if (needsNoAction(s)) { beginRunoutOrNext(s); return; }
    setTurn(s, boss(s));
  }

  function computePots(s) {
    const contrib = s.players.filter(p => p.total > 0).map(p => ({ pid: p.pid, total: p.total, folded: p.folded || !p.inHand }));
    (s.deadContrib || []).forEach(d => contrib.push({ pid: d.pid, total: d.total, folded: true }));
    const levels = [...new Set(contrib.filter(c => !c.folded).map(c => c.total))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    levels.forEach(lv => {
      let amount = 0;
      contrib.forEach(c => { amount += Math.max(0, Math.min(c.total, lv) - prev); });
      const elig = contrib.filter(c => !c.folded && c.total >= lv).map(c => c.pid);
      if (amount > 0) pots.push({ amount, elig });
      prev = lv;
    });
    // 폴드한 사람이 최고 레벨보다 더 낸 칩 (드묾) → 마지막 팟에 추가
    let extra = 0;
    contrib.forEach(c => { if (c.total > prev) extra += c.total - prev; });
    if (extra && pots.length) pots[pots.length - 1].amount += extra;
    return pots;
  }

  function settle(s, showdown) {
    const l = live(s);
    const pots = computePots(s);
    const won = {};
    const evals = {};
    const potInfo = [];
    if (!showdown || l.length === 1) {
      const w = l[0];
      const total = pots.reduce((a, p) => a + p.amount, 0);
      won[w.pid] = total;
      potInfo.push({ amount: total, winners: [w.pid] });
    } else {
      l.forEach(p => {
        const hole = getHole(s, p.pid);
        s.shown[p.pid] = hole;
        evals[p.pid] = best5(allCards(s, p.pid, hole));
      });
      pots.forEach(pot => {
        const cands = pot.elig.filter(pid => evals[pid]);
        if (!cands.length) return;
        let best = null, ws = [];
        cands.forEach(pid => {
          const c = best ? cmpScore(evals[pid].score, best) : 1;
          if (c > 0) { best = evals[pid].score; ws = [pid]; }
          else if (c === 0) ws.push(pid);
        });
        // 딜러 왼쪽부터 순서로 정렬 (나머지 칩 배분)
        ws.sort((a, b) => ((player(s, a).seat - s.dealerSeat + MAX_SEATS - 1) % MAX_SEATS) - ((player(s, b).seat - s.dealerSeat + MAX_SEATS - 1) % MAX_SEATS));
        const share = Math.floor(pot.amount / ws.length);
        let rem = pot.amount - share * ws.length;
        ws.forEach(pid => { won[pid] = (won[pid] || 0) + share + (rem > 0 ? 1 : 0); if (rem > 0) rem--; });
        potInfo.push({ amount: pot.amount, winners: ws });
      });
    }
    Object.keys(won).forEach(pid => { const p = player(s, pid); if (p) p.stack += won[pid]; });
    const winners = Object.keys(won).map(pid => {
      const p = player(s, pid);
      return { pid, name: p.name, amount: won[pid], hand: evals[pid] ? { name: evals[pid].name, cards: evals[pid].cards, cat: evals[pid].score[0] } : null };
    }).sort((a, b) => b.amount - a.amount);
    const shownList = Object.keys(s.shown).filter(pid => player(s, pid)).map(pid => {
      const p = player(s, pid);
      const all = allCards(s, pid, s.shown[pid]);
      const e = evals[pid] || (all.length >= 5 ? best5(all) : null);
      return { pid, name: p.name, cards: s.shown[pid], ups: (s.ups[pid] || []).slice(), hand: e ? e.name : null, best: e ? e.cards : null };
    });
    const players = inHandPlayers(s).map(p => ({
      pid: p.pid, name: p.name, seat: p.seat, start: p.startStack, end: p.stack, net: p.stack - p.startStack,
      folded: p.folded, cards: s.shown[p.pid] || null, ups: s.ups[p.pid] ? s.ups[p.pid].slice() : null
    }));
    s.result = {
      handNo: s.handNo, game: gameOf(s), time: Date.now(), showdown: !!(showdown && l.length > 1),
      board: s.board.slice(), pot: pots.reduce((a, p) => a + p.amount, 0),
      winners, shown: shownList, pots: potInfo.map(pi => ({ amount: pi.amount, winners: pi.winners.map(id => (player(s, id) || {}).name) })),
      players, log: s.log.slice()
    };
    winners.forEach(w => addLog(s, `🏆 ${w.name} +${fmt(w.amount)}${w.hand ? ' · ' + w.hand.name : ''}`));
    s.result.log = s.log.slice();
    s.players.forEach(p => { p.bet = 0; p.acted = false; });
    s.phase = 'result';
    s.runout = false;
    s.turn = null; s.turnSeq++;
    s.curBet = 0;
    s.deadPot = 0; s.deadContrib = [];
  }

  // 상대가 모두 폴드해서 이긴 사람이 원하면 자기 패를 공개
  function revealWinner(s, pid) {
    const r = s.result;
    if (s.phase !== 'result' || !r || r.showdown || r.rev || r.handNo !== s.handNo) return { ok: false, err: '지금은 공개할 수 없어요' };
    const w = r.winners.find(x => x.pid === pid), p = player(s, pid);
    if (!w || !p) return { ok: false, err: '이긴 사람만 공개할 수 있어요' };
    const hole = getHole(s, pid);
    if (!hole.length) return { ok: false, err: '공개할 카드가 없어요' };
    s.shown[pid] = hole;
    const all = allCards(s, pid, hole);
    const e = all.length >= 5 ? best5(all) : null;
    if (e) w.hand = { name: e.name, cards: e.cards, cat: e.score[0] };
    r.shown.push({ pid, name: p.name, cards: hole, ups: (s.ups[pid] || []).slice(), hand: e ? e.name : null, best: e ? e.cards : null });
    const rp = r.players.find(x => x.pid === pid); if (rp) rp.cards = hole;
    r.rev = pid;
    addLog(s, `${p.name}: 패 공개 ${hole.join(' ')}${e ? ' · ' + e.name : ''}`);
    r.log = s.log.slice();
    return { ok: true };
  }

  // 시간 초과/자리비움 시 자동 액션
  function autoAct(s, pid) {
    if (s.phase === 'draw' && s.turn === pid) return applyDraw(s, pid, []);
    const L = legal(s, pid);
    if (!L) return { ok: false };
    return applyAction(s, pid, { type: L.canCheck ? 'check' : 'fold' });
  }

  return {
    RANKS, SUITS, MAX_SEATS, newDeck, shuffle, eval5, best5, cmpScore, handName,
    newState, addPlayer, removePlayer, startHand, applyAction, legal, autoAct, runoutStep,
    canStart, eligible, player, bySeat, freeSeats, getHole, potTotal, computePots, hide, reveal, fmt,
    GAMES, gameOf, isBetting, phaseName, allCards, partScore, pickOpen, applyDraw, applyOpen, autoOpen, getDeck, revealWinner
  };
});
