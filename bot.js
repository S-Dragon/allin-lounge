/* 올인 라운지 - 봇 두뇌 (리더 기기가 대신 생각해서 둔다) */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine.js'));
  else root.Bot = factory(root.Engine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const NAMES = ['곰돌이', '여우', '다람쥐', '부엉이', '너구리', '고슴도치', '수달', '판다', '펭귄'];

  // 남은 카드로 몬테카를로 승률 계산
  function equity(hole, board, nOpp, iters) {
    const used = new Set(hole.concat(board));
    const deck = E.newDeck().filter(c => !used.has(c));
    let win = 0;
    for (let it = 0; it < iters; it++) {
      // 부분 셔플
      const need = 5 - board.length + nOpp * 2;
      for (let i = 0; i < need; i++) {
        const j = i + Math.floor(Math.random() * (deck.length - i));
        const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
      }
      let k = 0;
      const b = board.concat(deck.slice(k, k + 5 - board.length)); k += 5 - board.length;
      const mine = E.best5(hole.concat(b)).score;
      let best = 1, ties = 0;
      for (let o = 0; o < nOpp; o++) {
        const oh = [deck[k++], deck[k++]];
        const c = E.cmpScore(mine, E.best5(oh.concat(b)).score);
        if (c < 0) { best = 0; break; }
        if (c === 0) ties++;
      }
      if (best) win += ties ? 1 / (ties + 1) : 1;
    }
    return win / iters;
  }

  // 드로우·세븐포커용 승률: 상대의 보이는 카드는 그대로 두고 안 보이는 카드만 무작위로 채움
  function equityOpen(s, pid, iters) {
    const total = E.gameOf(s) === 'draw' ? 5 : 7;
    const mine = E.allCards(s, pid);
    const opps = s.players.filter(o => o.pid !== pid && o.inHand && !o.folded).slice(0, 4)
      .map(o => ((s.ups && s.ups[o.pid]) || []).concat(s.board || []));
    const used = new Set(mine);
    opps.forEach(o => o.forEach(c => used.add(c)));
    Object.keys(s.ups || {}).forEach(k => s.ups[k].forEach(c => used.add(c)));
    const deck = E.newDeck().filter(c => !used.has(c));
    const need = Math.max(0, total - mine.length) + opps.reduce((a, o) => a + Math.max(0, total - o.length), 0);
    if (need > deck.length) return 0.5;
    let win = 0;
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < need; i++) {
        const j = i + Math.floor(Math.random() * (deck.length - i));
        const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
      }
      let k = 0;
      const take = n => { const out = deck.slice(k, k + n); k += n; return out; };
      const my = E.best5(mine.concat(take(Math.max(0, total - mine.length)))).score;
      let best = 1, ties = 0;
      for (const o of opps) {
        const c = E.cmpScore(my, E.best5(o.concat(take(Math.max(0, total - o.length)))).score);
        if (c < 0) { best = 0; break; }
        if (c === 0) ties++;
      }
      if (best) win += ties ? 1 / (ties + 1) : 1;
    }
    return win / iters;
  }

  // AI 수준: 쉬움은 대충 보고 자주 따라오고, 어려움은 더 정확히 계산하고 큰 베팅 앞에서 신중함
  const LEVELS = { easy: '쉬움', normal: '보통', hard: '어려움' };
  const LV = {
    easy: { iters: 0.3, noise: 0.2, raise: 0.12, bluff: 0.03, loose: 0.14, respect: 0 },
    normal: { iters: 1, noise: 0, raise: 0, bluff: 0.07, loose: 0, respect: 0 },
    hard: { iters: 2.5, noise: 0, raise: -0.02, bluff: 0.1, loose: -0.01, respect: 0.16 }
  };
  function levelOf(p) { return p && LV[p.level] ? p.level : 'normal'; }

  // 파이브카드 드로우: 버릴 카드 고르기 (버릴 카드의 위치 목록)
  function drawPick(hole, level) {
    const sc = E.eval5(hole);
    const vals = hole.map(c => E.RANKS.indexOf(c[0]) + 2);
    const all = [0, 1, 2, 3, 4];
    if (sc[0] >= 4) return [];
    const cnt = {};
    vals.forEach(v => { cnt[v] = (cnt[v] || 0) + 1; });
    if (sc[0] >= 1) return all.filter(i => cnt[vals[i]] === 1); // 페어·투페어·트리플: 짝 없는 카드만 교체
    if (level === 'easy') { // 쉬움: 플러시·스트레이트를 노리지 않고 높은 카드 2장만 남김
      const ord = all.slice().sort((a, b) => vals[b] - vals[a]);
      return ord.slice(2);
    }
    // 플러시 4장
    for (const su of E.SUITS) { const same = all.filter(i => hole[i][1] === su); if (same.length === 4) return all.filter(i => hole[i][1] !== su); }
    // 양방 스트레이트 4장
    for (let skip = 0; skip < 5; skip++) {
      const four = vals.filter((_, i) => i !== skip).sort((a, b) => a - b);
      if (new Set(four).size === 4 && four[3] - four[0] === 3 && four[3] < 14) return [skip];
    }
    // 그 외: J 이상 높은 카드 최대 2장만 남김 (없으면 가장 높은 1장)
    const order = all.slice().sort((a, b) => vals[b] - vals[a]);
    let keep = order.filter(i => vals[i] >= 11).slice(0, 2);
    if (!keep.length) keep = [order[0]];
    return all.filter(i => !keep.includes(i));
  }

  // 봇 한 번의 결정
  function decide(s, pid) {
    const lvName = levelOf(E.player(s, pid)), lv = LV[lvName];
    if (s.phase === 'draw') return s.turn === pid ? { type: 'draw', idx: drawPick(E.getHole(s, pid), lvName) } : null;
    const L = E.legal(s, pid);
    if (!L) return null;
    const p = E.player(s, pid);
    const hole = E.getHole(s, pid);
    const opp = s.players.filter(o => o.pid !== pid && o.inHand && !o.folded).length;
    let eq = E.gameOf(s) === 'holdem'
      ? equity(hole, s.board, Math.max(1, Math.min(opp, 4)), Math.round((s.board.length ? 220 : 160) * lv.iters))
      : equityOpen(s, pid, Math.round(160 * lv.iters));
    const pot = L.pot;
    const potOdds = L.toCall > 0 ? L.toCall / (pot + L.toCall) : 0;
    const r = Math.random();
    if (lv.noise) eq = Math.max(0, Math.min(1, eq + (Math.random() - 0.5) * 2 * lv.noise));
    // 어려움: 상대가 크게 베팅할수록 상대 패가 좋다고 보고 내 승률을 낮춰 잡음
    if (lv.respect && L.toCall > 0) eq -= lv.respect * Math.min(1, L.toCall / Math.max(1, pot - L.toCall));
    // 성격: 봇마다 살짝 다른 공격성
    const aggr = 0.85 + ((p.seat * 37) % 30) / 100;
    const strong = 1 / (opp + 1) + 0.25; // 평균보다 확실히 좋은 패
    const raiseTo = mult => {
      let to = Math.round((s.curBet + (pot + L.toCall) * mult) / s.settings.bb) * s.settings.bb;
      to = Math.max(L.minTo, Math.min(L.maxTo, to));
      return to >= L.maxTo ? { type: 'allin' } : { type: 'raise', to };
    };
    if (L.canRaise && (eq * aggr > strong + 0.15 + lv.raise || (eq * aggr > strong + lv.raise && r < 0.5))) {
      if (lvName === 'hard') {
        // 어려움: 아주 좋은 패는 가끔 숨기고, 패가 좋을수록 크게 베팅
        if (eq > 0.8 && L.canCheck && r < 0.15) return { type: 'check' };
        return raiseTo(eq > 0.8 ? (r < 0.5 ? 1 : 0.75) : 0.6);
      }
      if (eq > 0.85 && r < 0.3) return raiseTo(1.2);
      return raiseTo(r < 0.5 ? 0.5 : 0.75);
    }
    // 가끔 블러핑
    if (L.canRaise && L.canCheck && r < lv.bluff * aggr) return raiseTo(lvName === 'hard' ? 0.66 : 0.5);
    if (L.canCheck) return { type: 'check' };
    if (eq > potOdds + 0.03 - lv.loose || (L.toCall <= s.settings.bb && eq > 0.18)) return { type: 'call' };
    return { type: 'fold' };
  }

  function pickName(s) {
    const used = new Set(s.players.map(p => p.name));
    for (const n of NAMES) if (!used.has('봇 ' + n)) return '봇 ' + n;
    return '봇 ' + Math.floor(Math.random() * 100);
  }

  return { decide, equity, equityOpen, drawPick, pickName, LEVELS, levelOf };
});
