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

  // 봇 한 번의 결정
  function decide(s, pid) {
    const L = E.legal(s, pid);
    if (!L) return null;
    const p = E.player(s, pid);
    const hole = E.getHole(s, pid);
    const opp = s.players.filter(o => o.pid !== pid && o.inHand && !o.folded).length;
    const eq = equity(hole, s.board, Math.max(1, Math.min(opp, 4)), s.board.length ? 220 : 160);
    const pot = L.pot;
    const potOdds = L.toCall > 0 ? L.toCall / (pot + L.toCall) : 0;
    const r = Math.random();
    // 성격: 봇마다 살짝 다른 공격성
    const aggr = 0.85 + ((p.seat * 37) % 30) / 100;
    const strong = 1 / (opp + 1) + 0.25; // 평균보다 확실히 좋은 패
    const raiseTo = mult => {
      let to = Math.round((s.curBet + (pot + L.toCall) * mult) / s.settings.bb) * s.settings.bb;
      to = Math.max(L.minTo, Math.min(L.maxTo, to));
      return to >= L.maxTo ? { type: 'allin' } : { type: 'raise', to };
    };
    if (L.canRaise && (eq * aggr > strong + 0.15 || (eq * aggr > strong && r < 0.5))) {
      if (eq > 0.85 && r < 0.3) return raiseTo(1.2);
      return raiseTo(r < 0.5 ? 0.5 : 0.75);
    }
    // 가끔 블러핑
    if (L.canRaise && L.canCheck && r < 0.07 * aggr) return raiseTo(0.5);
    if (L.canCheck) return { type: 'check' };
    if (eq > potOdds + 0.03 || (L.toCall <= s.settings.bb && eq > 0.18)) return { type: 'call' };
    return { type: 'fold' };
  }

  function pickName(s) {
    const used = new Set(s.players.map(p => p.name));
    for (const n of NAMES) if (!used.has('봇 ' + n)) return '봇 ' + n;
    return '봇 ' + Math.floor(Math.random() * 100);
  }

  return { decide, equity, pickName };
});
