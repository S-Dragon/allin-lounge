/* 올인 라운지 - 텍사스 홀덤 엔진 (순수 로직, 브라우저/Node 공용) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RANKS = '23456789TJQKA';
  const SUITS = 'shdc';
  const MAX_SEATS = 9;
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

  /* ---------- 상태 ---------- */
  function newState(code, settings) {
    return {
      v: 1, ver: 1, code,
      settings: Object.assign({ sb: 10, bb: 20, stack: 1000, turnSecs: 30 }, settings || {}),
      players: [], bank: {},
      phase: 'waiting', handNo: 0, dealerSeat: -1,
      board: [], deck: '', holes: {}, shown: {},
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
    // 들고 올 칩: 누적 코인이 시작 칩보다 많으면 그 금액, 아니면 시작 칩
    const buyin = Math.max(s.settings.stack, Math.floor(Number(stack) || 0));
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
    if (p.inHand && !p.folded && s.phase !== 'waiting' && s.phase !== 'result') {
      // 핸드 중이면 폴드 처리 후 제거
      if (s.turn === pid) applyAction(s, pid, { type: 'fold' });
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
    if (s.turn === pid) advanceTurn(s);
    return { ok: true };
  }

  function canStart(s) { return s.players.filter(eligible).length >= 2; }

  function startHand(s, rnd) {
    const ps = bySeat(s).filter(eligible);
    if (ps.length < 2) { s.phase = 'waiting'; s.turn = null; return { ok: false, err: '참가자가 2명 이상 필요해요' }; }
    s.handNo += 1;
    s.result = null; s.board = []; s.holes = {}; s.shown = {}; s.runout = false;
    s.deadPot = 0; s.deadContrib = [];
    s.log = [];
    s.players.forEach(p => {
      p.bet = 0; p.total = 0; p.folded = false; p.allin = false; p.acted = false;
      p.inHand = eligible(p); p.startStack = p.stack;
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
    order.forEach(p => { hands[p.pid] = [deck.pop()]; });
    order.forEach(p => { hands[p.pid].push(deck.pop()); });
    Object.keys(hands).forEach(pid => { s.holes[pid] = hide(hands[pid], holeKey(s, pid)); });
    setDeck(s, deck);
    // 블라인드
    let sbP, bbP;
    if (ps.length === 2) { sbP = d; bbP = nextSeat(s, d.seat, p => p.inHand); }
    else { sbP = nextSeat(s, d.seat, p => p.inHand); bbP = nextSeat(s, sbP.seat, p => p.inHand); }
    postBlind(s, sbP, s.settings.sb);
    postBlind(s, bbP, s.settings.bb);
    s.sbSeat = sbP.seat; s.bbSeat = bbP.seat;
    s.curBet = s.settings.bb;
    s.minRaise = s.settings.bb;
    s.phase = 'preflop';
    s.lastAction = null;
    s.autoNext = true;
    addLog(s, `#${s.handNo} 핸드 시작 · 딜러 ${d.name}`);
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
    if (!p || s.turn !== pid || !canAct(p)) return null;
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

  function advanceTurn(s) {
    if (s.phase === 'waiting' || s.phase === 'result' || s.runout) return;
    if (live(s).length <= 1) { checkHandEnd(s); return; }
    if (roundDone(s) || needsNoAction(s) && roundDone(s)) { nextStreet(s); return; }
    const cur = player(s, s.turn);
    const fromSeat = cur ? cur.seat : s.dealerSeat;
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

  function dealStreet(s) {
    const deck = getDeck(s);
    if (s.board.length === 0) { deck.pop(); s.board.push(deck.pop(), deck.pop(), deck.pop()); s.phase = 'flop'; }
    else if (s.board.length === 3) { deck.pop(); s.board.push(deck.pop()); s.phase = 'turn'; }
    else if (s.board.length === 4) { deck.pop(); s.board.push(deck.pop()); s.phase = 'river'; }
    setDeck(s, deck);
  }

  function nextStreet(s) {
    collectBets(s);
    if (s.board.length === 5) { settle(s, true); return; }
    if (needsNoAction(s)) { beginRunoutOrNext(s); return; }
    dealStreet(s);
    addLog(s, `── ${({ flop: '플랍', turn: '턴', river: '리버' })[s.phase]}: ${s.board.join(' ')}`);
    if (needsNoAction(s)) { beginRunoutOrNext(s); return; }
    const first = nextSeat(s, s.dealerSeat, canAct);
    setTurn(s, first);
  }

  // 남은 액션이 없으면 카드 공개 후 보드를 차례로 깐다 (리더가 runoutStep 호출)
  function beginRunoutOrNext(s) {
    collectBets(s);
    if (live(s).length <= 1) { checkHandEnd(s); return; }
    s.runout = true;
    s.turn = null; s.turnSeq++;
    live(s).forEach(p => { s.shown[p.pid] = getHole(s, p.pid); });
    if (s.board.length === 5) settle(s, true);
  }

  function runoutStep(s) {
    if (!s.runout || s.phase === 'result') return false;
    if (s.board.length < 5) {
      dealStreet(s);
      addLog(s, `── ${({ flop: '플랍', turn: '턴', river: '리버' })[s.phase]}: ${s.board.join(' ')}`);
      return true;
    }
    settle(s, true);
    return true;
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
        evals[p.pid] = best5(hole.concat(s.board));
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
      const e = evals[pid] || (s.board.length >= 3 ? best5(s.shown[pid].concat(s.board)) : null);
      return { pid, name: p.name, cards: s.shown[pid], hand: e ? e.name : null, best: e ? e.cards : null };
    });
    const players = inHandPlayers(s).map(p => ({
      pid: p.pid, name: p.name, seat: p.seat, start: p.startStack, end: p.stack, net: p.stack - p.startStack,
      folded: p.folded, cards: s.shown[p.pid] || null
    }));
    s.result = {
      handNo: s.handNo, time: Date.now(), showdown: !!(showdown && l.length > 1),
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

  // 시간 초과/자리비움 시 자동 액션
  function autoAct(s, pid) {
    const L = legal(s, pid);
    if (!L) return { ok: false };
    return applyAction(s, pid, { type: L.canCheck ? 'check' : 'fold' });
  }

  return {
    RANKS, SUITS, MAX_SEATS, newDeck, shuffle, eval5, best5, cmpScore, handName,
    newState, addPlayer, removePlayer, startHand, applyAction, legal, autoAct, runoutStep,
    canStart, eligible, player, bySeat, freeSeats, getHole, potTotal, computePots, hide, reveal, fmt
  };
});
