/* 올인 라운지 - 화면 & 온라인 동기화 */
(function () {
  'use strict';
  const E = window.Engine;
  const Bot = window.Bot;
  const fmt = E.fmt;

  /* ---------- 설정 ---------- */
  // 443 포트를 쓰는 서버를 먼저 시도 (회사·학교 와이파이에서도 잘 뚫림)
  const BROKERS = [
    'wss://mqtt.eclipseprojects.io:443/mqtt',
    'wss://public:public@public.cloud.shiftr.io:443',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];
  const NS = 'allin-lounge/v1/';
  const APP_V = 37; // 배포할 때마다 index.html의 ?v= 와 함께 올린다. 같은 방에 더 새 버전이 있으면 스스로 새로고침
  const ONLINE_MS = 13000;
  const PING_MS = 4000;
  const RESULT_MS = 7000;
  const RUNOUT_MS = 1400;
  const AWAY_TURN_MS = 4000;
  const REMOVE_AWAY_MS = 45000;
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

  /* ---------- 유틸 ---------- */
  const $ = id => document.getElementById(id);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach(c => { if (c == null || c === false) return; el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c))); });
    return el;
  }
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const store = {
    get(k, d) { try { const v = localStorage.getItem('allin.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('allin.' + k, JSON.stringify(v)); } catch (e) {} }
  };
  let toastTimer;
  function toast(msg, ms) {
    const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms || 2200);
  }
  function genCode() { let s = ''; for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return s; }
  const SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
  function cardEl(c, cls) {
    if (!c) return h('div', { class: 'card back ' + (cls || '') });
    if (c === 'empty') return h('div', { class: 'card empty ' + (cls || '') });
    const r = c[0] === 'T' ? '10' : c[0];
    const red = c[1] === 'h' || c[1] === 'd';
    return h('div', { class: 'card ' + c[1] + (red ? ' red' : '') + ' ' + (cls || '') }, h('span', { class: 'r', text: r }), h('span', { class: 's', text: SUIT_SYM[c[1]] }));
  }

  /* ---------- 상태 ---------- */
  const me = { pid: store.get('pid', null) || uid(), name: store.get('name', '') };
  store.set('pid', me.pid);
  let code = null;
  let S = null;                 // 현재 게임 상태
  let history = [];             // 이 방의 핸드 기록
  let myHoles = {};             // 핸드 번호 -> 내 카드
  const peers = new Map();      // pid -> {name, last}
  let connectedAt = 0, createdByMe = false, lastPingSent = 0;
  const local = { turnSeq: -1, turnAt: 0, stateAt: 0, resultHand: -1, resultAt: 0, lastBubble: {}, dismissed: -1 };
  let raiseOpen = false, raiseVal = 0;
  const pickSel = new Set(); let pickKey = ''; // 드로우 교환·세븐포커 오픈 카드 선택
  let pending = null;

  /* ---------- 로비 ---------- */
  $('nick').value = me.name;
  const params = new URLSearchParams(location.search);
  const urlCode = (params.get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (urlCode) { $('codeInput').value = urlCode; }
  // 개발용: ?dev=ws://localhost:PORT 로 로컬 브로커 사용
  const devBroker = params.get('dev');
  if (devBroker && /^ws:\/\/(localhost|127\.0\.0\.1):\d+$/.test(devBroker)) BROKERS.splice(0, BROKERS.length, devBroker + '/mqtt', devBroker + '/mqtt');
  renderRecent();

  function needNick() {
    const n = $('nick').value.trim();
    if (!n) { toast('닉네임을 먼저 입력해주세요'); $('nick').focus(); return null; }
    me.name = n.slice(0, 12); store.set('name', me.name); return me.name;
  }
  $('showCreate').onclick = () => { $('createBox').classList.toggle('hidden'); };
  $('joinBtn').onclick = () => {
    if (!needNick()) return;
    const c = $('codeInput').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length < 4) { toast('방 코드를 확인해주세요'); return; }
    enterRoom(c, false);
  };
  $('codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('joinBtn').click(); });
  $('createBtn').onclick = () => {
    if (!needNick()) return;
    const [sb, bb] = $('optBlind').value.split('/').map(Number);
    const settings = { sb, bb, stack: Number($('optStack').value), turnSecs: Number($('optTurn').value), game: E.GAMES[$('optGame').value] ? $('optGame').value : 'holdem' };
    enterRoom(genCode(), settings);
  };

  function renderRecent() {
    const list = store.get('recent', []);
    const box = $('recent'); box.textContent = '';
    if (!list.length) return;
    box.appendChild(h('div', { class: 'recent-head' }, h('h3', { text: '최근 방' }),
      h('button', { class: 'clear-all', text: '전체 지우기', onclick: () => {
        if (!confirm('최근 방 목록을 모두 지울까요?')) return;
        list.forEach(r => { try { localStorage.removeItem('allin.hist.' + r.code); } catch (e) {} });
        store.set('recent', []); renderRecent(); toast('최근 방을 모두 지웠어요');
      } })));
    list.slice(0, 6).forEach(r => box.appendChild(h('div', { class: 'recent-row' },
      h('button', { class: 'recent-go', onclick: () => { if (!needNick()) return; enterRoom(r.code, false); } },
        h('b', { text: r.code }), h('span', { text: new Date(r.t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) })),
      h('button', { class: 'recent-del', title: '지우기', 'aria-label': r.code + ' 지우기', text: '✕', onclick: () => {
        store.set('recent', store.get('recent', []).filter(x => x.code !== r.code));
        try { localStorage.removeItem('allin.hist.' + r.code); } catch (e) {}
        renderRecent();
      } }))));
  }
  function addRecent() {
    const list = store.get('recent', []).filter(r => r.code !== code);
    list.unshift({ code, t: Date.now() });
    store.set('recent', list.slice(0, 8));
  }

  /* ---------- 연결 ---------- */
  const T = sfx => NS + code + '/' + sfx;

  function enterRoom(c, settings) {
    chatLog.length = 0; chatUnread = 0; $('chatBar').classList.add('hidden'); renderChat();
    code = c; S = null; history = store.get('hist.' + code, []); myHoles = store.get('myholes.' + code, {}); peers.clear();
    createdByMe = !!settings;
    watchCoin(me.name);
    $('lobby').classList.add('hidden'); $('game').classList.remove('hidden');
    $('codeLbl').textContent = code;
    const q = new URLSearchParams(); q.set('r', code); if (devBroker) q.set('dev', devBroker);
    window.history.replaceState(null, '', '?' + q.toString());
    setNet('wait');
    $('centerMsg').textContent = '연결 중…';
    connect(settings);
    requestWakeLock();
  }

  // 모든 중계 서버에 동시에 연결해서 같은 메시지를 주고받는다.
  // 기기마다 뚫리는 서버가 달라도 하나만 겹치면 같이 플레이할 수 있음.
  let clients = [], joinTimer = null, connGen = 0;
  const diag = {}; // 서버별 연결 상태 (화면 표시용)
  function hostOf(u) { return u.replace(/^wss?:\/\/([^@]*@)?/, '').split(/[:/]/)[0]; }
  function renderDiag() {
    if (S) return;
    let el = document.getElementById('diag');
    const cm = $('centerMsg');
    if (!el) { el = h('div', { id: 'diag', class: 'diag' }); cm.appendChild(el); }
    el.textContent = '';
    Object.keys(diag).forEach(k => el.appendChild(h('div', { text: `${k}: ${diag[k]}` })));
  }
  const seenActs = new Set();
  function anyConnected() { return clients.some(c => c.connected); }
  function updateNet() { setNet(anyConnected() ? 'ok' : (clients.length ? 'wait' : 'bad')); }
  function closeAll() { clients.forEach(c => { try { c.end(true); } catch (e) {} }); clients = []; }

  function connect(settings) {
    closeAll();
    Object.keys(diag).forEach(k => delete diag[k]);
    const gen = ++connGen;
    let created = false, firstOk = false;
    const tryCreate = () => {
      if (settings && !created && gen === connGen) { created = true; createRoom(settings); }
    };
    BROKERS.forEach(raw => {
      let url = raw;
      const auth = url.match(/^wss:\/\/([^:@]+):([^@]+)@/);
      if (auth) url = url.replace(auth[1] + ':' + auth[2] + '@', '');
      let c;
      try {
        c = mqtt.connect(url, {
          username: auth ? auth[1] : undefined, password: auth ? auth[2] : undefined,
          clientId: 'al_' + me.pid + '_' + Math.random().toString(16).slice(2, 6),
          keepalive: 30, reconnectPeriod: 3000, connectTimeout: 10000, clean: true
        });
      } catch (e) { return; }
      clients.push(c);
      const hn = hostOf(raw);
      diag[hn] = '연결 중…'; renderDiag();
      c.on('error', e => { if (gen !== connGen) return; diag[hn] = '실패 (' + String(e && e.message || e).slice(0, 40) + ')'; renderDiag(); });
      c.on('close', () => { if (gen !== connGen) return; if (!c.connected && diag[hn] !== '연결됨' && !/실패/.test(diag[hn])) { diag[hn] = '끊김'; renderDiag(); } });
      c.on('connect', () => {
        if (gen !== connGen) return;
        diag[hn] = '연결됨'; renderDiag();
        updateNet();
        const coinTopics = Object.keys(coinSubs).map(coinTopic);
        if (coinTopics.length) c.subscribe(coinTopics, { qos: 1 });
        c.subscribe([SEASON_TOPIC].concat(OLD_DATA), { qos: 1 });
        if (seasonView) c.subscribe(NS + seasonPrefix(seasonView.id) + '#', { qos: 1 });
        c.subscribe([T('s'), T('a'), T('p'), T('h'), T('c')], { qos: 1 }, () => {
          if (gen !== connGen) return;
          if (!firstOk) { firstOk = true; connectedAt = Date.now(); }
          sendPing(true);
          if (S && isLeader()) {
            // 새로 붙은 서버에도 최신 상태를 남겨둔다
            c.publish(T('s'), JSON.stringify(S), { qos: 1, retain: true });
          }
          if (settings) {
            // 만든 사람: 첫 서버가 붙고 잠깐 기다렸다가 생성 (다른 서버도 붙을 시간)
            setTimeout(tryCreate, coins[coinKey(me.name)] ? 300 : 2000);
          } else if (!S) {
            const cm = $('centerMsg'); const d = document.getElementById('diag'); cm.textContent = '방을 찾는 중…'; if (d) cm.appendChild(d);
          }
        });
      });
      ['reconnect', 'offline', 'close', 'error'].forEach(ev => c.on(ev, updateNet));
      c.on('message', (t, buf) => { if (gen === connGen) onMessage(t, buf); });
    });
    clearTimeout(joinTimer);
    joinTimer = setTimeout(() => {
      if (gen !== connGen || S) return;
      const cm = $('centerMsg'); cm.textContent = '';
      const ok = anyConnected();
      cm.appendChild(h('div', { text: !ok ? '중계 서버에 연결할 수 없어요. 네트워크를 확인해주세요.' : settings ? '방을 만들지 못했어요.' : '방을 찾을 수 없어요. 코드를 확인하거나, 방을 만든 사람이 접속 중인지 확인해주세요.' }));
      cm.appendChild(h('button', { class: 'btn primary', text: '다시 시도', onclick: () => { cm.textContent = '연결 중…'; connect(settings); } }));
      renderDiag();
    }, settings ? 15000 : 12000);
    updateNet();
  }

  function setNet(st) { const d = $('netDot'); d.className = 'net-dot ' + st; d.title = { ok: '연결됨', wait: '연결 중', bad: '연결 끊김' }[st]; }

  function publish(sfx, obj, retain) {
    const live = clients.filter(c => c.connected);
    if (!live.length) return false;
    const body = JSON.stringify(obj);
    live.forEach(c => c.publish(T(sfx), body, { qos: 1, retain: !!retain }));
    return true;
  }

  function sendPing(force) {
    const now = Date.now();
    if (!force && now - lastPingSent < 900) return;
    lastPingSent = now;
    publish('p', { pid: me.pid, name: me.name, t: now });
  }

  // 2026-12-17 Cha 요청: 예전 닉네임 기록(초기화 이전 저장 위치)을 서버에서 지운다.
  // 보관(retained)된 예전 기록을 받으면 빈 내용으로 덮어써서 삭제한다.
  const OLD_DATA = ['_coins/#', '_coins2/#', '_probe/#', '_s1/#', '_s2/#', '_s3/#', '_s4/#', '_s5/#'].map(x => NS + x);
  const OLD_RE = /^(_coins|_coins2|_probe|_s\d+)\/[^#+]+$/;
  function wipe(topic) { clients.forEach(c => { if (c.connected) { try { c.publish(topic, '', { qos: 1, retain: true }); } catch (e) {} } }); }
  function purgeOld(topic, buf) {
    const rest = topic.slice(NS.length);
    if (!buf || !buf.length) return rest === '_season' || OLD_RE.test(rest);
    if (OLD_RE.test(rest)) { wipe(topic); return true; }
    if (rest === '_season') {
      // 예전 시즌별 저장 위치도 찾아서 지운 뒤, 시즌 설정 자체를 지운다
      try { const m = JSON.parse(buf.toString()); (m.list || []).slice(0, 60).forEach(x => { if (Number.isInteger(x.id) && x.id > 5 && x.id < 1000) clients.forEach(c => { if (c.connected) c.subscribe(NS + '_s' + x.id + '/#', { qos: 1 }); }); }); } catch (e) {}
      setTimeout(() => wipe(topic), 6000);
      return true;
    }
    return false;
  }
  function onMessage(topic, buf) {
    if (topic.startsWith(NS + '_') && purgeOld(topic, buf)) return;
    let m; try { m = JSON.parse(buf.toString()); } catch (e) { return; }
    const sfx = topic.slice(topic.lastIndexOf('/') + 1);
    if (topic === SEASON_TOPIC) return; // 시즌제 폐지: 예전 시즌 설정은 무시
    const cm = topic.slice(NS.length).match(/^_bank1\/([0-9a-f]+)$/);
    if (cm) {
      onCoin(cm[1], m);
      if (seasonView) viewRec(cm[1], m);
      return;
    }
    if (sfx === 'p') {
      if (!m || !m.pid || m.pid === me.pid) return;
      if (m.errTo === me.pid && m.err) toast(String(m.err).slice(0, 60));
      const known = peers.get(m.pid);
      const isNew = !known || Date.now() - known.last > ONLINE_MS;
      peers.set(m.pid, { name: String(m.name || '').slice(0, 12), last: Date.now() });
      if (isNew) sendPing();
    } else if (sfx === 's') {
      if (!m || m.code !== code || !Array.isArray(m.players)) return;
      if (S && m.ver < S.ver) return;
      if (S && m.ver === S.ver && (!m.leader || !S.leader || m.leader >= S.leader)) return;
      setState(m);
    } else if (sfx === 'a') {
      if (!m || !m.id || seenActs.has(m.id)) return;
      seenActs.add(m.id); if (seenActs.size > 500) seenActs.clear();
      if (isLeader()) handleAction(m);
    } else if (sfx === 'h') {
      if (Array.isArray(m)) mergeHistory(m);
    } else if (sfx === 'c') {
      onChat(m);
    }
  }

  function setState(ns) {
    const prev = S;
    if (!prev) addRecent();
    S = ns;
    S.players.forEach(p => { if (!p.bot) watchCoin(p.name); });
    // 내 카드는 이 폰에 따로 기억 (폴드해도 기록에서 볼 수 있게)
    const meP = E.player(S, me.pid);
    if (meP && meP.inHand && S.handNo) {
      const hc = E.getHole(S, me.pid).concat((S.ups && S.ups[me.pid]) || []);
      if (hc.length && (myHoles[S.handNo] || []).join() !== hc.join()) { myHoles[S.handNo] = hc; const ks = Object.keys(myHoles).map(Number).sort((a, b) => b - a); ks.slice(100).forEach(k => delete myHoles[k]); store.set('myholes.' + code, myHoles); }
    }
    const now = Date.now();
    local.stateAt = now;
    if (S.phase === 'open' && (!prev || prev.phase !== 'open' || prev.handNo !== S.handNo)) local.openAt = now;
    if (prev && prev.settings && prev.settings.game !== S.settings.game && E.GAMES[S.settings.game]) {
      const playing = S.phase !== 'waiting' && S.phase !== 'result';
      toast(playing ? `다음 핸드부터 ${E.GAMES[S.settings.game]}로 바뀌어요` : `게임: ${E.GAMES[S.settings.game]}`, 2600);
    }
    if (S.turnSeq !== local.turnSeq) { local.turnSeq = S.turnSeq; local.turnAt = now; local.botDelay = 900 + Math.random() * 1600; }
    if (S.phase === 'result' && S.result && local.resultHand !== S.result.handNo) {
      local.resultHand = S.result.handNo; local.resultAt = now;
      mergeHistory([S.result]);
    } else if (S.phase === 'result' && S.result && S.result.rev && !(prev && prev.result && prev.result.rev && prev.result.handNo === S.result.handNo)) {
      local.resultAt = now; // 패를 공개하면 볼 시간을 다시 준다
      mergeHistory([S.result]);
      // 결과창을 닫았던 사람에게도 다시 보여주고, 테이블 전체에 크게 띄운다
      if (local.dismissed === S.result.handNo) local.dismissed = -1;
      if (prev) setTimeout(() => { if (S && S.result && S.result.rev) tauntBubble(S.result); }, 50);
    }
    if ((S.appv || 0) > APP_V) needUpdate(S.appv);
    if (pending && (S.turnSeq !== pending.turnSeq || S.turn !== me.pid)) pending = null;
    if (S.turn !== me.pid) raiseOpen = false;
    if (S.turn === me.pid && (!prev || prev.turn !== me.pid || prev.turnSeq !== S.turnSeq)) {
      raiseOpen = false;
      if (navigator.vibrate) try { navigator.vibrate(120); } catch (e) {}
    }
    render(prev);
  }

  function mergeHistory(list) {
    const byNo = new Map(history.map(x => [x.handNo + ':' + x.time, x]));
    let changed = false;
    list.forEach(x => {
      if (!x || !x.handNo) return;
      const k = x.handNo + ':' + x.time, old = byNo.get(k);
      if (!old || (x.rev && !old.rev)) { byNo.set(k, x); changed = true; }
    });
    if (!changed) return;
    history = [...byNo.values()].sort((a, b) => b.time - a.time).slice(0, 200);
    store.set('hist.' + code, history.slice(0, 100));
    if (!$('histModal').classList.contains('hidden')) renderHistory();
  }

  /* ---------- 시즌 ---------- */
  // 시즌 설정은 중계 서버에 보관. 시즌마다 누적 기록 저장 위치가 달라서 지난 시즌 기록이 그대로 남는다.
  const SEASON_TOPIC = NS + '_season';
  let season = { cur: 0, list: [{ id: 0, name: '프리시즌' }], updated: 0 };
  let seasonView = null; // 시즌 기록 탭에서 보고 있는 시즌 {id, recs}
  // 2026-12-17 전체 초기화: 시즌 구분 없이 새 저장 위치 한 곳만 쓴다 (다음에 또 초기화하려면 숫자를 올린다)
  function seasonPrefix() { return '_bank1/'; }
  function seasonName(id) { const x = season.list.find(v => v.id === id); return x ? x.name : (id ? `시즌 ${id}` : '프리시즌'); }
  function onSeason(m) {
    if (!m || typeof m.cur !== 'number' || !Array.isArray(m.list) || (m.updated || 0) <= (season.updated || 0)) return;
    const list = m.list.filter(x => x && Number.isInteger(x.id) && x.id >= 0 && x.id < 1000).slice(0, 60)
      .map(x => ({ id: x.id, name: String(x.name || (x.id ? `시즌 ${x.id}` : '프리시즌')).slice(0, 20), start: x.start || 0, end: x.end || 0 }));
    if (!list.some(x => x.id === m.cur)) return;
    const oldCur = season.cur;
    season = { cur: m.cur, list, updated: m.updated };
    if (oldCur !== season.cur) {
      // 누적 기록을 새 시즌 것으로 바꿔서 다시 받는다
      const keys = Object.keys(coinSubs);
      if (keys.length) clients.forEach(c => { if (c.connected) c.unsubscribe(keys.map(k => NS + seasonPrefix(oldCur) + k)); });
      keys.forEach(k => { delete coins[k]; delete coinSubs[k]; });
      watchCoin(me.name);
      if (S) S.players.forEach(p => { if (!p.bot) watchCoin(p.name); });
      seasonPick = null; // 시즌 기록 탭도 새 시즌을 기본으로
    }
    if (S) render(S);
    if (!$('histModal').classList.contains('hidden')) renderHistory();
  }
  function viewRec(key, m) {
    if (!m || typeof m.coins !== 'number') return;
    const cur = seasonView.recs[key];
    if (cur && (cur.updated || 0) > (m.updated || 0)) return;
    seasonView.recs[key] = m;
    if (!$('histModal').classList.contains('hidden') && histTab === 'season') { clearTimeout(viewRec.t); viewRec.t = setTimeout(renderHistory, 150); }
  }
  function setSeasonView(id) {
    if (seasonView && seasonView.id === id) return;
    clients.forEach(c => { if (!c.connected) return; if (seasonView) c.unsubscribe(NS + seasonPrefix(seasonView.id) + '#'); if (id != null) c.subscribe(NS + seasonPrefix(id) + '#', { qos: 1 }); });
    seasonView = id == null ? null : { id, recs: {} };
  }

  /* ---------- 닉네임별 뱅크 (중계 서버에 보관) ---------- */
  // 저장값 coins 는 예전 기준(새 닉네임 2,000)을 그대로 쓰고, 화면과 규칙에서는 BANK_OFF 를 더한 값을 쓴다.
  // 합계(뱅크 + 테이블 칩) = coins + BANK_OFF, 새 닉네임의 합계는 10,000.
  const NEW_COINS = 2000;
  const BANK_OFF = 8000;
  const BANK_UNIT = 10000;   // 정산 때 빠지는 칩, 올인(파산) 때 충전되는 칩
  const SETTLE_OVER = 12000; // 뱅크 + 테이블 칩이 이 값을 넘으면 정산 가능
  const coins = {};      // key -> {name, coins, hands, wins}
  const coinSubs = {};   // key -> 구독 시각
  function coinKey(name) {
    return Array.from(new TextEncoder().encode(String(name).trim())).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  const coinTopic = key => NS + seasonPrefix(season.cur) + key;
  function watchCoin(name) {
    if (!name) return;
    const key = coinKey(name);
    if (coinSubs[key]) return;
    coinSubs[key] = Date.now();
    setTimeout(() => { if (S && !coins[key]) renderDock(E.player(S, me.pid)); }, 4200);
    clients.forEach(c => { if (c.connected) c.subscribe(coinTopic(key), { qos: 1 }); });
  }
  // 닉네임의 합계 (뱅크 + 테이블에 들고 있는 칩)
  function coinOf(name) { const r = coins[coinKey(name)]; return r ? r.coins + BANK_OFF : (coinSubs[coinKey(name)] && Date.now() - coinSubs[coinKey(name)] > 4000 ? NEW_COINS + BANK_OFF : null); }
  function recOf(name) { return coins[coinKey(name)] || null; }
  function settlesOf(name) { const r = recOf(name); return r ? r.settles || 0 : 0; }
  function bustsOf(name) { const r = recOf(name); return r ? r.busts || 0 : 0; }
  function canSettle(p) { const c = p && !p.bot ? coinOf(p.name) : null; return c != null && c > SETTLE_OVER; }
  // 뱅크 = 합계 - 테이블 칩: 앉을 때 들고 온 칩만큼 뱅크에서 빠지고, 일어나면 남은 칩이 돌아온다.
  // (저장값은 핸드 손익 합계라서, 탭을 그냥 닫아도 테이블 위 칩을 잃지 않음)
  function walletOf(p) {
    const c = coinOf(p.name);
    if (c == null) return null;
    const playing = p.inHand && S && S.phase !== 'waiting' && S.phase !== 'result';
    return c - (playing && p.startStack != null ? p.startStack : p.stack);
  }
  // 닉네임별 승률 (모든 방 합산, 이긴 핸드 / 참여한 핸드)
  function winRateOf(name) {
    const r = coins[coinKey(name)];
    return r && r.hands > 0 ? Math.round((r.wins || 0) / r.hands * 100) : null;
  }
  let seatRefresh = null;
  function onCoin(key, m) {
    if (!m || typeof m.coins !== 'number') return;
    const cur = coins[key];
    if (cur && (cur.updated || 0) > (m.updated || 0)) return;
    coins[key] = m;
    // 정산·올인 충전이 일어나면 그 사람 자리에 말풍선
    if (cur && S) {
      const sp = S.players.find(x => !x.bot && coinKey(x.name) === key);
      if (sp) {
        if ((m.busts || 0) > (cur.busts || 0)) { seatBubble(sp.pid, [h('span', { text: `올인! 뱅크 +${fmt(BANK_UNIT)} 충전 💸` })], 4500, 'bankmsg'); if (sp.pid === me.pid) toast(`뱅크와 칩을 모두 잃어 뱅크에 ${fmt(BANK_UNIT)}칩이 충전됐어요 (올인 ${m.busts}회)`, 3800); }
        if ((m.settles || 0) > (cur.settles || 0)) { seatBubble(sp.pid, [h('span', { text: `정산 완료! 🏆 ${m.settles}회` })], 4500, 'bankmsg'); if (sp.pid === me.pid) toast(`정산 완료! ${fmt(BANK_UNIT)}칩을 정산했어요 (정산 ${m.settles}회)`, 3800); }
      }
    }
    // 자리에 보이는 뱅크·승률도 갱신 (효과는 다시 재생하지 않음)
    if (S && !seatRefresh) seatRefresh = setTimeout(() => { seatRefresh = null; if (S) render(S); }, 300);
    if (!$('histModal').classList.contains('hidden') && histTab === 'rank') renderHistory();
    if (S) renderDock(E.player(S, me.pid));
  }
  function recordCoins(result) {
    // 리더만 호출: 이 핸드 손익을 닉네임별 기록에 더한다
    const humans = (result.players || []).filter(p => !String(p.pid).startsWith('bot_'));
    humans.forEach(p => watchCoin(p.name));
    const apply = () => humans.forEach(p => {
      const key = coinKey(p.name);
      const prev = coins[key] || { name: p.name, coins: NEW_COINS, hands: 0, wins: 0 };
      const won = result.winners.some(w => w.pid === p.pid);
      const rec = { name: p.name, coins: prev.coins + p.net, hands: (prev.hands || 0) + 1, wins: (prev.wins || 0) + (won ? 1 : 0),
        settles: prev.settles || 0, busts: prev.busts || 0, updated: Math.max(Date.now(), (prev.updated || 0) + 1) };
      // 올인: 뱅크와 테이블 칩이 모두 바닥나면 뱅크에 10,000칩 충전
      if (rec.coins + BANK_OFF <= 0) { rec.coins += BANK_UNIT; rec.busts++; }
      onCoin(key, rec);
      publishRaw(coinTopic(key), rec, true);
    });
    const allKnown = humans.every(p => coins[coinKey(p.name)] || Date.now() - coinSubs[coinKey(p.name)] > 4000);
    if (allKnown) apply(); else setTimeout(apply, 4000);
  }
  // 리더만 호출: 정산. 합계가 12,000을 넘으면 10,000칩을 빼고 정산 횟수를 올린다.
  // 뱅크에서 먼저 빼고, 모자라면 테이블 칩에서 뺀다. 반환값은 테이블 칩에서 뺄 양(실패하면 문자열).
  function settleCheck(pl) {
    const prev = recOf(pl.name);
    const total = coinOf(pl.name);
    if (total == null) return '뱅크 기록을 아직 불러오지 못했어요';
    if (total <= SETTLE_OVER) return `뱅크와 칩의 합이 ${fmt(SETTLE_OVER)}을 넘어야 정산할 수 있어요`;
    const bank = total - pl.stack;
    return { prev: prev || { name: pl.name, coins: NEW_COINS, hands: 0, wins: 0 }, fromStack: Math.max(0, BANK_UNIT - Math.max(0, bank)) };
  }
  function settleApply(pl, chk) {
    const prev = chk.prev, key = coinKey(pl.name);
    const rec = { name: pl.name, coins: prev.coins - BANK_UNIT, hands: prev.hands || 0, wins: prev.wins || 0,
      settles: (prev.settles || 0) + 1, busts: prev.busts || 0, updated: Math.max(Date.now(), (prev.updated || 0) + 1) };
    onCoin(key, rec);
    publishRaw(coinTopic(key), rec, true);
  }
  function publishRaw(topic, obj, retain) {
    const body = JSON.stringify(obj);
    clients.forEach(c => { if (c.connected) c.publish(topic, body, { qos: 1, retain: !!retain }); });
  }

  /* ---------- 리더 (진행 담당) ---------- */
  // 온라인인 사람 중 좌석 번호가 가장 앞선 사람이 진행을 맡는다. 폰이 잠들면 다음 사람이 이어받음.
  function onlineSet() {
    const now = Date.now();
    const set = new Set([me.pid]);
    peers.forEach((v, pid) => { if (now - v.last < ONLINE_MS) set.add(pid); });
    return set;
  }
  function leaderPid() {
    const on = [...onlineSet()];
    const seatOf = pid => { const p = S && E.player(S, pid); return p ? p.seat : 99; };
    on.sort((a, b) => seatOf(a) - seatOf(b) || (a < b ? -1 : 1));
    return on[0];
  }
  function isLeader() {
    if (!S || !anyConnected()) return false;
    if (!createdByMe && Date.now() - connectedAt < 2500) return false; // 다른 사람 신호를 먼저 듣는다
    return leaderPid() === me.pid;
  }

  function commit(before) {
    S.ver += 1; S.leader = me.pid; S.at = Date.now();
    S.appv = Math.max(S.appv || 0, APP_V);
    publish('s', S, true);
    const next = JSON.parse(JSON.stringify(S));
    if (before) S = before; // 화면 효과가 이전 상태와 비교할 수 있게
    setState(next);
  }
  function work(fn) {
    // 상태 사본에 변경을 적용하고 배포
    const draft = JSON.parse(JSON.stringify(S));
    const prevHand = draft.result ? draft.result.handNo : -1;
    const out = fn(draft);
    if (out === false) return out;
    const before = S;
    S = draft;
    if (S.phase === 'result' && S.result && S.result.handNo !== prevHand) {
      const list = [S.result].concat(history.filter(x => !(x.handNo === S.result.handNo && x.time === S.result.time))).slice(0, 40);
      publish('h', list, true);
      recordCoins(S.result);
    }
    commit(before);
    return out;
  }

  // 사람 1명 이상 + 총 2명 이상이어야 진행 (봇끼리만 돌지 않게)
  function canPlay(s) { return E.canStart(s) && s.players.some(p => !p.bot && E.eligible(p)); }

  // 지금 진행 중인 핸드에 아직 살아 있는지
  function busyInHand(s, p) { return p.inHand && !p.folded && s.phase !== 'waiting' && s.phase !== 'result'; }
  function dropLeaving(s) { s.players.filter(p => p.leaving).forEach(p => E.removePlayer(s, p.pid)); }

  function createRoom(settings) {
    S = E.newState(code, settings);
    E.addPlayer(S, me.pid, me.name, 0, coinOf(me.name) || 0);
    S.host = me.pid;
    addRecent();
    publish('h', [], true);
    commit();
    toast('방이 만들어졌어요! 공유로 친구를 초대하세요', 2500);
  }

  function handleAction(a) {
    if (!a || !a.pid || !S) return;
    const p = E.player(S, a.pid);
    let err = null, republishHist = false;
    work(s => {
      const pl = E.player(s, a.pid);
      switch (a.type) {
        case 'sit': {
          if (pl) { pl.name = String(a.name || pl.name).slice(0, 12); pl.away = false; break; }
          const known = coinOf(a.name);
          const r = E.addPlayer(s, a.pid, a.name, a.seat, known != null && coins[coinKey(a.name)] ? known : (Number(a.coins) || 0));
          if (!r.ok) { err = r.err; return false; }
          break;
        }
        case 'leave': if (!pl) return false; E.removePlayer(s, a.pid); break;
        case 'show': {
          const r = E.revealWinner(s, a.pid);
          if (!r.ok) return false;
          republishHist = true;
          break;
        }
        case 'standup': {
          // 일어서기: 핸드에 참여 중이면 그 핸드가 끝난 뒤에 자리를 비운다 (다시 누르면 취소)
          if (!pl) return false;
          if (pl.leaving) { pl.leaving = false; break; }
          if (busyInHand(s, pl)) pl.leaving = true; else E.removePlayer(s, a.pid);
          break;
        }
        case 'rebuy':
          if (!pl) return false;
          if (pl.stack > 0) { err = '칩이 다 떨어졌을 때만 리바이할 수 있어요'; return false; }
          if (pl.inHand && s.phase !== 'result' && s.phase !== 'waiting') { err = '핸드가 끝난 뒤에 받을 수 있어요'; return false; }
          {
            // 뱅크에서 시작 칩만큼 다시 꺼내 온다 (뱅크가 모자라면 있는 만큼)
            const bank = pl.bot ? null : coinOf(pl.name);
            const amt = bank != null && bank > 0 ? Math.min(s.settings.stack, bank) : s.settings.stack;
            pl.stack = amt; pl.buyin = (pl.buyin || s.settings.stack) + amt;
          }
          break;
        case 'settle': {
          if (!pl || pl.bot) return false;
          if (pl.inHand && s.phase !== 'result' && s.phase !== 'waiting') { err = '핸드가 끝난 뒤에 정산할 수 있어요'; return false; }
          const chk = settleCheck(pl);
          if (typeof chk === 'string') { err = chk; return false; }
          if (chk.fromStack > 0) { pl.stack -= chk.fromStack; pl.buyin = (pl.buyin || s.settings.stack) - chk.fromStack; }
          settleApply(pl, chk);
          break;
        }
        case 'sitout': if (!pl) return false; pl.sitOut = !!a.val; break;
        case 'addbot': {
          if (!pl) { err = '자리에 앉은 사람만 봇을 부를 수 있어요'; return false; }
          if (!E.freeSeats(s).length) { err = '빈 자리가 없어요'; return false; }
          const bid = 'bot_' + uid();
          E.addPlayer(s, bid, Bot.pickName(s));
          E.player(s, bid).bot = true;
          E.player(s, bid).level = Bot.LEVELS[a.level] ? a.level : 'normal';
          break;
        }
        case 'botlevel': {
          const t = E.player(s, a.target);
          if (!pl || !t || !t.bot || !Bot.LEVELS[a.level] || t.level === a.level) return false;
          t.level = a.level;
          break;
        }
        case 'kick': {
          const t = E.player(s, a.target);
          if (!pl || !t || t.bot || !t.away) { err = '연결이 끊긴 사람만 내보낼 수 있어요'; return false; }
          E.removePlayer(s, t.pid);
          break;
        }
        case 'kickbot': {
          const bots = s.players.filter(x => x.bot);
          if (!bots.length) { err = '내보낼 봇이 없어요'; return false; }
          const target = (a.target && bots.find(x => x.pid === a.target)) || bots.find(x => !x.inHand || x.folded || s.phase === 'waiting' || s.phase === 'result') || bots[bots.length - 1];
          E.removePlayer(s, target.pid);
          break;
        }
        case 'rename': if (!pl) return false; pl.name = String(a.name || pl.name).slice(0, 12); break;
        case 'start':
          if (s.phase !== 'waiting' && s.phase !== 'result') return false;
          dropLeaving(s);
          if (!canPlay(s)) { err = '칩이 있는 참가자가 2명 이상 필요해요 (봇을 추가해 보세요)'; return false; }
          E.startHand(s); break;
        case 'setgame':
          if (!pl) { err = '자리에 앉은 사람만 게임을 바꿀 수 있어요'; return false; }
          if (!E.GAMES[a.game] || s.settings.game === a.game) return false;
          s.settings.game = a.game; break;
        case 'draw': {
          if (a.turnSeq !== s.turnSeq) return false;
          const r = E.applyDraw(s, a.pid, a.idx);
          if (!r.ok) { err = r.err; return false; }
          break;
        }
        case 'open': {
          const r = E.applyOpen(s, a.pid, a.i);
          if (!r.ok) return false;
          break;
        }
        case 'fold': case 'check': case 'call': case 'raise': case 'allin': {
          if (a.turnSeq !== s.turnSeq) return false;
          const r = E.applyAction(s, a.pid, a);
          if (!r.ok) { err = r.err; return false; }
          break;
        }
        default: return false;
      }
    });
    if (republishHist && S.result) {
      // 공개된 패가 핸드 기록에도 남게 다시 배포
      publish('h', [S.result].concat(history.filter(x => !(x.handNo === S.result.handNo && x.time === S.result.time))).slice(0, 40), true);
    }
    if (err && a.pid === me.pid) toast(err);
    else if (err) publish('p', { pid: me.pid, name: me.name, t: Date.now(), errTo: a.pid, err });
    void p;
  }

  function askSettle() {
    const mine = S && E.player(S, me.pid);
    if (!mine || !canSettle(mine)) return;
    if (!confirm(`정산할까요?\n\n뱅크와 칩의 합 ${fmt(coinOf(mine.name))}에서 ${fmt(BANK_UNIT)}칩을 빼고 정산 횟수가 1 올라가요. 뱅크가 모자라면 테이블 칩에서 빠져요.`)) return;
    sendAction({ type: 'settle' });
  }
  function sendAction(a) {
    if (!S) return;
    a.pid = me.pid; a.id = uid();
    if (['fold', 'check', 'call', 'raise', 'allin', 'draw'].includes(a.type)) {
      a.turnSeq = S.turnSeq;
      pending = { turnSeq: S.turnSeq, a, at: Date.now(), tries: 1 };
    }
    if (isLeader()) handleAction(a);
    else if (!publish('a', a)) toast('연결이 끊겼어요. 다시 연결 중…');
  }

  // 리더 주기 작업
  setInterval(() => {
    const now = Date.now();
    if (anyConnected() && now - lastPingSent > PING_MS) sendPing(true);
    // 내 액션이 반영 안 됐으면 한 번 더 보냄
    if (pending && now - pending.at > 2500 && pending.tries < 3 && S && S.turnSeq === pending.turnSeq) {
      pending.tries++; pending.at = now;
      if (isLeader()) handleAction(pending.a); else publish('a', pending.a);
    }
    if (!isLeader()) { tick(); return; }
    const on = onlineSet();
    // 자리 비움 표시 갱신
    const awayChanges = S.players.filter(p => !p.bot && p.away !== !on.has(p.pid));
    if (awayChanges.length) work(s => { s.players.forEach(p => { if (!p.bot) { const a = !on.has(p.pid); if (a && !p.away) p.awayAt = Date.now(); p.away = a; } }); });
    // 연결이 끊긴 지 오래된 사람은 자리에서 뺀다 (진행 중인 핸드는 폴드 처리된 뒤)
    const gone = S.players.filter(p => !p.bot && p.away && now - (p.awayAt || now) > REMOVE_AWAY_MS &&
      (!p.inHand || p.folded || S.phase === 'waiting' || S.phase === 'result') && S.turn !== p.pid);
    if (gone.length) work(s => { gone.forEach(g => { if (E.player(s, g.pid)) E.removePlayer(s, g.pid); }); });
    // 일어서기 예약: 폴드했거나 핸드에 없으면 바로 자리에서 뺀다 (결과 화면 동안은 자리를 유지)
    if (S.phase !== 'result' && S.players.some(p => p.leaving && !busyInHand(S, p))) {
      work(s => { s.players.filter(p => p.leaving && !busyInHand(s, p)).forEach(p => E.removePlayer(s, p.pid)); });
    }
    const betting = E.isBetting(S);
    if (betting && S.runout) {
      if (now - local.stateAt > RUNOUT_MS) work(s => { E.runoutStep(s); });
    } else if (S.phase === 'open') {
      // 세븐포커 오픈 카드: 봇은 바로, 사람은 시간 안에 못 고르면 자동으로 골라줌
      const el = now - (local.openAt || now);
      const limit = (S.settings.turnSecs > 0 ? S.settings.turnSecs : 60) * 1000 + 800;
      const due = p => p.bot ? el > 1200 : ((p.away && el > AWAY_TURN_MS) || (p.sitOut && el > 1500) || el > limit);
      if (S.players.some(p => p.inHand && !p.folded && !p.opened && due(p))) work(s => { if (s.phase !== 'open') return false; if (!E.autoOpen(s, due)) return false; });
    } else if ((betting || S.phase === 'draw') && S.turn) {
      const tp = E.player(S, S.turn);
      const elapsed = now - local.turnAt;
      const limit = S.settings.turnSecs > 0 ? S.settings.turnSecs * 1000 + 800 : Infinity;
      if (!tp) { /* 떠난 사람 차례는 엔진이 처리 */ }
      else if (tp.bot) {
        if (elapsed > local.botDelay) {
          const seq = S.turnSeq;
          work(s => {
            if (s.turnSeq !== seq) return false;
            const a = Bot.decide(s, s.turn) || { type: 'fold' };
            const r = a.type === 'draw' ? E.applyDraw(s, s.turn, a.idx) : E.applyAction(s, s.turn, a);
            if (!r.ok) E.autoAct(s, s.turn);
          });
        }
      }
      else if ((tp.away && elapsed > AWAY_TURN_MS) || (tp.sitOut && elapsed > 1500) || elapsed > limit) {
        const seq = S.turnSeq;
        work(s => { if (s.turnSeq !== seq) return false; E.autoAct(s, s.turn); });
      }
    } else if (S.phase === 'result' && S.autoNext) {
      const askable = S.result && !S.result.showdown && S.result.winners.some(w => { const wp = E.player(S, w.pid); return wp && !wp.bot && !wp.away; });
      const resMs = S.result && S.result.showdown ? RESULT_MS + 1500 : (S.result && S.result.rev ? RESULT_MS - 1500 : askable ? RESULT_MS : RESULT_MS - 2000);
      if (now - local.resultAt > resMs) {
        work(s => {
          dropLeaving(s);
          s.players.forEach(p => { if (p.bot && p.stack === 0) { p.stack = s.settings.stack; p.rebuys = (p.rebuys || 0) + 1; } });
          if (canPlay(s)) E.startHand(s);
          else { s.phase = 'waiting'; s.result = s.result; }
        });
      }
    } else if (S.phase === 'waiting' && S.autoNext && canPlay(S) && now - local.stateAt > 3000) {
      work(s => { E.startHand(s); });
    }
    tick();
  }, 400);

  /* ---------- 화면 ---------- */
  function seatPos(idx, n) {
    // idx 0 = 아래 가운데, 시계방향으로 n칸 균등 배치
    const ang = (90 + idx * 360 / n) * Math.PI / 180;
    return { x: 50 + 40 * Math.cos(ang), y: 50 + 39 * Math.sin(ang) };
  }

  function render(prev) {
    if (!S) return;
    const mine = E.player(S, me.pid);
    const mySeat = mine ? mine.seat : 0;
    // 앉아 있으면 참가자만 균등 배치(나는 아래), 관전 중이면 9자리 모두 표시
    const order = E.bySeat(S).map(p => p.seat);
    const myIdx = mine ? order.indexOf(mySeat) : 0;
    const layoutN = mine ? Math.max(order.length, 2) : E.MAX_SEATS;
    const rot = seat => mine ? (order.indexOf(seat) - myIdx + order.length) % order.length : seat;
    const result = S.phase === 'result' ? S.result : null;
    const winnerPids = new Set(result ? result.winners.map(w => w.pid) : []);
    const shown = S.shown || {};
    const game = E.gameOf(S);

    // 좌석
    const seatsEl = $('seats'); seatsEl.textContent = '';
    const occupied = new Map(S.players.map(p => [p.seat, p]));
    for (let seat = 0; seat < E.MAX_SEATS; seat++) {
      if (mine && !occupied.has(seat)) continue;
      const pos = seatPos(rot(seat), layoutN);
      const p = occupied.get(seat);
      if (p) seatXY[p.pid] = pos;
      if (!p) {
        if (!mine && S.players.length < E.MAX_SEATS) {
          seatsEl.appendChild(h('div', { class: 'seat empty-seat', style: `left:${pos.x}%;top:${pos.y}%` },
            h('button', { onclick: () => sendAction({ type: 'sit', name: me.name, seat, coins: coinOf(me.name) || 0 }) }, h('div', { class: 'plate', text: '+ 앉기' }))));
        }
        continue;
      }
      const isMe = p.pid === me.pid;
      const cls = ['seat'];
      if (isMe) cls.push('me');
      if (S.turn === p.pid) cls.push('turn');
      if (p.inHand && p.folded) cls.push('folded');
      if (p.away || p.sitOut) cls.push('away');
      if (winnerPids.has(p.pid)) cls.push('winner');
      if (p.inHand && p.allin && !p.folded && S.phase !== 'waiting' && S.phase !== 'result') cls.push('isallin');
      // 카드
      let cards = null;
      const inPlay = p.inHand && S.phase !== 'waiting';
      if (inPlay && !(p.folded && !shown[p.pid])) {
        const ups = (S.ups && S.ups[p.pid]) || [];
        const best = result ? (result.winners.find(w => w.pid === p.pid) || {}).hand : null;
        const mk = (c, extra) => cardEl(c, (best && c && best.cards.includes(c) ? 'hl ' : '') + (extra || ''));
        let els;
        if (shown[p.pid]) els = shown[p.pid].map(c => mk(c)).concat(ups.map(c => mk(c, 'up')));
        else if (game === 'seven') {
          // 뒤집힌 카드는 장수만, 오픈 카드는 그대로 보여줌
          const nDown = E.getHole(S, p.pid).length;
          const stub = h('div', { class: 'card back stub' }, h('span', { class: 'cnt', text: '×' + nDown }));
          els = [stub].concat(ups.map(c => mk(c, 'up')));
        }
        else if (isMe) els = E.getHole(S, me.pid).map(c => mk(c));
        else els = (game === 'draw' ? [null, null, null, null, null] : [null, null]).map(c => mk(c));
        cards = h('div', { class: 'cards n' + els.length + (game === 'seven' && !shown[p.pid] ? ' stud' : '') }, els);
      }
      let tag = null;
      if (winnerPids.has(p.pid)) tag = h('span', { class: 'tag win', text: '+' + fmt(result.winners.find(w => w.pid === p.pid).amount) });
      else if (p.inHand && p.allin && S.phase !== 'waiting') tag = h('span', { class: 'tag allin', text: '올인' });
      else if (p.inHand && p.folded && S.phase !== 'waiting') tag = h('span', { class: 'tag', text: '폴드' });
      else if (S.phase === 'open' && p.inHand && !p.opened) tag = h('span', { class: 'tag act', text: '고르는 중' });
      else if (p.leaving) tag = h('span', { class: 'tag', text: '곧 일어남' });
      else if (p.away) tag = h('span', { class: 'tag kick', text: mine ? '끊김 · 내보내기' : '연결 끊김' });
      else if (p.sitOut) tag = h('span', { class: 'tag', text: '자리 비움' });
      else if (p.stack === 0 && !p.inHand) tag = h('span', { class: 'tag', text: '칩 없음' });
      let timer = null;
      if (S.turn === p.pid && S.settings.turnSecs > 0) timer = h('div', { class: 'timer' }, h('i', { 'data-timer': '1' }));
      let handName = null;
      if (shown[p.pid]) {
        const all = E.allCards(S, p.pid, shown[p.pid]);
        const b = all.length >= 5 ? E.best5(all) : null;
        if (b) handName = h('div', { class: 'hand-name', text: b.name.replace(/ \(.*\)/, '') });
      } else if (game === 'draw' && p.inHand && !p.folded && p.drew != null && (S.phase === 'draw' || S.phase === 'bet2')) {
        handName = h('div', { class: 'hand-name drew', text: p.drew ? `${p.drew}장 교환` : '스테이' });
      }
      let bubble = null;
      if (S.lastAction && S.lastAction.pid === p.pid && S.phase !== 'result' && (!prev || !prev.lastAction || prev.lastAction.seq !== S.lastAction.seq)) {
        bubble = h('div', { class: 'bubble', text: S.lastAction.text });
        local.lastBubble = { pid: p.pid, at: Date.now() };
      }
      const canKick = mine && !isMe && !p.bot && p.away;
      if (p.bot && mine) cls.push('botseat');
      const lvl = p.bot ? Bot.levelOf(p) : null;
      const el = h('div', { class: cls.join(' '), style: `left:${pos.x}%;top:${pos.y}%`,
        onclick: canKick ? () => { if (confirm(`연결이 끊긴 ${p.name} 님을 내보낼까요?`)) sendAction({ type: 'kick', target: p.pid }); }
          : (p.bot && mine ? () => openBotSheet(p.pid) : null) },
        bubble, cards,
        h('div', { class: 'plate' },
          S.dealerSeat === p.seat && S.phase !== 'waiting' ? h('div', { class: 'dealer', text: 'D' }) : null,
          h('div', { class: 'name', text: (isMe ? '나 · ' : '') + (p.bot ? '🤖 ' + p.name.replace(/^봇 /, '') : p.name) }),
          lvl ? h('div', { class: 'lvl ' + lvl, text: Bot.LEVELS[lvl] }) : null,
          statLine(p),
          h('div', { class: 'stack', text: fmt(p.stack) }),
          timer, tag),
        handName);
      seatsEl.appendChild(el);
      if (bubble) setTimeout(() => bubble.remove(), 1800);
      // 베팅 칩
      if (p.bet > 0) {
        const bx = pos.x + (50 - pos.x) * 0.42, by = pos.y + (47 - pos.y) * 0.42;
        seatsEl.appendChild(h('div', { class: 'bet', style: `left:${bx}%;top:${by}%`, text: fmt(p.bet) }));
      }
    }

    playFx(prev);

    // 가운데: 보드
    const boardEl = $('board'); boardEl.textContent = '';
    const prevBoard = prev && prev.handNo === S.handNo ? prev.board.length : 0;
    const best = result && result.winners[0] && result.winners[0].hand ? result.winners[0].hand.cards : null;
    if (S.phase !== 'waiting') {
      const slots = game === 'holdem' ? 5 : S.board.length;
      for (let i = 0; i < slots; i++) {
        const c = S.board[i];
        let cls = i >= prevBoard && c ? 'deal' : '';
        if (best && c) cls += best.includes(c) ? ' hl' : ' dim';
        boardEl.appendChild(c ? cardEl(c, cls) : cardEl('empty'));
      }
    }
    const pot = E.potTotal(S) - S.players.reduce((a, p) => a + p.bet, 0);
    const total = E.potTotal(S);
    $('pot').textContent = S.phase === 'waiting' || S.phase === 'result' ? '' : (total ? `팟 ${fmt(total)}` : '') + (pot && pot !== total ? `` : '');
    const setGame = E.GAMES[S.settings.game] ? S.settings.game : 'holdem';
    const shownGame = S.phase === 'waiting' ? setGame : game;
    $('phaseLbl').textContent = E.GAMES[shownGame] + ' · ' + (S.phase === 'waiting' ? '대기 중' : `#${S.handNo} ${E.phaseName(S)}`) +
      (shownGame === 'seven' ? ` · 앤티 ${fmt(S.settings.sb)} · 벳 ${fmt(S.settings.bb)}` : ` · 블라인드 ${fmt(S.settings.sb)}/${fmt(S.settings.bb)}`) +
      (S.phase !== 'waiting' && setGame !== game ? ` · 다음: ${E.GAMES[setGame]}` : '');

    // 가운데 메시지
    const cm = $('centerMsg'); cm.textContent = '';
    if (S.phase === 'waiting') {
      const n = S.players.length;
      cm.appendChild(h('div', { text: n < 2 ? `친구를 기다리는 중 (${n}/9)` : `${n}명 참가 중` }));
      if (mine) cm.appendChild(h('div', { class: 'game-pick' }, Object.keys(E.GAMES).map(g =>
        h('button', { class: g === setGame ? 'on' : '', text: E.GAMES[g], onclick: () => sendAction({ type: 'setgame', game: g }) }))));
      if (mine && canPlay(S)) cm.appendChild(h('button', { class: 'btn primary', text: S.autoNext ? '곧 시작해요…' : '게임 시작', onclick: () => sendAction({ type: 'start' }) }));
      else if (!mine) cm.appendChild(h('div', { text: '빈 자리를 눌러 앉으세요' }));
      else if (n < 2) {
        cm.appendChild(h('button', { class: 'btn primary', text: '초대 링크 보내기', onclick: share }));
        cm.appendChild(h('button', { class: 'btn ghost', style: 'margin-left:6px', text: '🤖 봇 추가', onclick: () => sendAction({ type: 'addbot' }) }));
      }
    } else if (S.runout) cm.textContent = '올인! 카드를 공개합니다';
    else if (S.phase === 'draw') { const tp = S.turn && E.player(S, S.turn); cm.textContent = tp ? `${tp.pid === me.pid ? '내가' : tp.name + ' 님이'} 카드를 교환할 차례` : '카드 교환'; }
    else if (S.phase === 'open') cm.textContent = '오픈할 카드 1장을 고르는 중';

    renderResult(result);
    renderDock(mine);
    renderMenu(mine);
    if (botSheetPid) renderBotSheet();
    tick();
  }

  // 자리의 닉네임 아래: 뱅크 · 승률 · 정산/올인 횟수 (현재 판의 칩은 이름표에 따로 표시)
  function statLine(p) {
    if (p.bot) return null;
    const w = walletOf(p), wr = winRateOf(p.name);
    if (w == null) return null;
    return h('div', { class: 'pstat' },
      h('span', { class: w < 0 ? 'minus' : 'plus', text: '뱅크 ' + fmt(w) }),
      h('span', { class: 'wr', text: wr == null ? '승률 -' : `승률 ${wr}%` }),
      h('span', { class: 'sb', text: `정산 ${settlesOf(p.name)} · 올인 ${bustsOf(p.name)}` }));
  }

  /* ---------- 칩·올인 효과 ---------- */
  const seatXY = {};
  const POT = { x: 50, y: 47 };
  const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const betXY = pos => ({ x: pos.x + (POT.x - pos.x) * 0.42, y: pos.y + (POT.y - pos.y) * 0.42 });
  function buzz(pat) { if (navigator.vibrate) try { navigator.vibrate(pat); } catch (e) {} }
  function flyChips(from, to, n, delay, big, dur) {
    if (!from || !to) return;
    const fx = $('fx');
    for (let i = 0; i < n; i++) {
      const el = h('div', { class: 'chipfx' + (big ? ' big' : '') });
      const jx = (Math.random() - 0.5) * 5, jy = (Math.random() - 0.5) * 4;
      el.style.left = from.x + '%'; el.style.top = from.y + '%';
      fx.appendChild(el);
      const anim = el.animate([
        { left: from.x + '%', top: from.y + '%', opacity: 0, transform: 'translate(-50%,-50%) scale(.5)' },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1.15)', offset: 0.2 },
        { left: (to.x + jx) + '%', top: (to.y + jy) + '%', opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.85 },
        { left: (to.x + jx) + '%', top: (to.y + jy) + '%', opacity: 0, transform: 'translate(-50%,-50%) scale(.7)' }
      ], { duration: dur || 800, delay: (delay || 0) + i * 90, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' });
      anim.onfinish = () => el.remove();
      setTimeout(() => el.remove(), 4000);
    }
  }
  function allinBanner(name) {
    const fx = $('fx');
    const el = h('div', { class: 'allin-banner' }, h('b', { text: 'ALL IN!' }), h('span', { text: name + ' 올인' }));
    fx.appendChild(el);
    setTimeout(() => el.remove(), 1900);
    if (!calm) { const t = $('table'); t.classList.remove('shake'); void t.offsetWidth; t.classList.add('shake'); setTimeout(() => t.classList.remove('shake'), 600); }
    buzz([120, 50, 220]);
  }
  // 폴드·체크·콜·레이즈 등을 테이블 가운데에 크게 잠깐 보여줌
  function actionStamp(name, text) {
    const fx = $('fx');
    fx.querySelectorAll('.act-stamp').forEach(x => x.remove());
    const kind = /폴드/.test(text) ? 'fold' : /체크|스테이/.test(text) ? 'check' : /콜/.test(text) ? 'call' : /레이즈|벳/.test(text) ? 'raise' : 'etc';
    const m = String(text).match(/^(\S+)\s*(.*)$/) || [0, text, ''];
    const el = h('div', { class: 'act-stamp ' + kind }, h('b', { text: kind === 'etc' ? text : m[1] }), kind !== 'etc' && m[2] ? h('i', { text: m[2] }) : null, h('span', { text: name }));
    fx.appendChild(el);
    setTimeout(() => el.remove(), 1250);
  }
  function coinRain() {
    const fx = $('fx');
    for (let i = 0; i < 36; i++) {
      const el = h('div', { class: 'chipfx rain' + (i % 3 === 0 ? ' gold' : '') });
      const x = 8 + Math.random() * 84, drift = (Math.random() - 0.5) * 20;
      fx.appendChild(el);
      const anim = el.animate([
        { left: x + '%', top: '-6%', opacity: 1, transform: 'translate(-50%,-50%) rotate(0deg) scale(' + (0.8 + Math.random() * 0.8) + ')' },
        { left: (x + drift) + '%', top: '104%', opacity: 1, transform: 'translate(-50%,-50%) rotate(' + (360 + Math.random() * 540) + 'deg) scale(1)' }
      ], { duration: 1300 + Math.random() * 1100, delay: Math.random() * 900, easing: 'cubic-bezier(.4,0,.8,.6)', fill: 'both' });
      anim.onfinish = () => el.remove();
      setTimeout(() => el.remove(), 4000);
    }
  }
  function playFx(prev) {
    if (!prev || !S) return;
    const sameHand = prev.handNo === S.handNo;
    const prevP = pid => prev.players.find(x => x.pid === pid);
    // 1) 칩을 낼 때: 자리 → 내 베팅 위치
    S.players.forEach(p => {
      const before = sameHand ? ((prevP(p.pid) || {}).total || 0) : 0;
      const delta = (p.total || 0) - before;
      if (delta > 0 && S.phase !== 'waiting' && seatXY[p.pid]) {
        const n = Math.max(3, Math.min(8, Math.round(delta / S.settings.bb) + 2));
        flyChips(seatXY[p.pid], betXY(seatXY[p.pid]), n, 0, delta >= S.settings.bb * 10);
      }
    });
    // 2) 베팅 라운드가 끝나면: 각자 베팅 → 가운데 팟
    if (sameHand) {
      const hadBets = prev.players.filter(p => p.bet > 0);
      const cleared = hadBets.length && S.players.every(p => !p.bet) && (S.phase !== prev.phase || (S.runout && !prev.runout));
      if (cleared) {
        hadBets.forEach(p => { if (seatXY[p.pid]) flyChips(betXY(seatXY[p.pid]), POT, Math.max(4, Math.min(8, Math.round(p.bet / S.settings.bb) + 3)), 0, p.bet >= S.settings.bb * 10, 1000); });
        const pot = $('pot'); pot.classList.remove('bump'); void pot.offsetWidth; pot.classList.add('bump');
      }
    }
    // 2-1) 핸드가 끝나면: 가운데 팟 → 승자 자리
    if (S.phase === 'result' && S.result && (prev.phase !== 'result' || !sameHand)) {
      S.result.winners.forEach(w => { if (seatXY[w.pid]) flyChips(POT, seatXY[w.pid], 8, 500, true, 1100); });
    }
    // 3) 올인 선언
    const la = S.lastAction;
    if (la && (!prev.lastAction || prev.lastAction.seq !== la.seq || !sameHand)) {
      const p = E.player(S, la.pid);
      if (/올인/.test(la.text)) allinBanner(p ? p.name : '');
      else if (S.phase !== 'result') actionStamp(p ? p.name : '', la.text);
    }
  }

  // 결과 창은 화면 맨 위의 작은 띠로 띄운다 (테이블의 카드와 패가 가려지지 않게)
  $('game').appendChild($('result'));
  // 결과 연출: 슬로우모션으로 하나씩 공개
  function renderResult(result) {
    const box = $('result'), veil = $('veil');
    if (!result || local.dismissed === result.handNo) { box.classList.add('hidden'); veil.classList.add('hidden'); box.textContent = ''; return; }
    const canAsk = !result.showdown && !result.rev && local.noShow !== result.handNo && result.handNo === S.handNo && result.winners.some(w => w.pid === me.pid) && E.getHole(S, me.pid).length > 0;
    const rkey = result.handNo + ':' + (result.rev || '') + ':' + (canAsk ? 'ask' : '');
    if (box.dataset.hand === rkey && !box.classList.contains('hidden')) return;
    box.dataset.hand = rkey;
    box.textContent = '';
    const slow = !!result.showdown;
    const D = (el, sec) => { el.style.animationDelay = sec.toFixed(2) + 's'; return el; };
    const allinWin = result.winners.some(w => { const wp = E.player(S, w.pid); return wp && wp.allin; });
    box.className = 'result ' + (slow ? 'slow' : 'quick') + (allinWin ? ' allin-win' : '');
    if (allinWin) { box.appendChild(h('div', { class: 'allin-badge', text: '🔥 올인 승리!' })); setTimeout(coinRain, slow ? 900 : 300); buzz([80, 60, 80, 60, 200]); }
    box.appendChild(h('button', { class: 'x', text: '✕', onclick: () => { local.dismissed = result.handNo; renderResult(result); } }));
    box.appendChild(D(h('div', { class: 'trophy sm', text: '🏆' }), 0.15));
    const split = result.winners.length > 1;
    let t = 0.4;
    result.winners.forEach(w => {
      const amt = h('div', { class: 'wamt sm', text: '+0 칩' });
      const row = h('div', { class: 'wrow' },
        D(h('div', { class: 'wname sm', text: `${w.name} 승리${split ? '' : '!'}` }), t));
      if (w.hand) {
        row.appendChild(D(h('div', { class: 'hname stamp', text: w.hand.name }), t + 0.4));
        const cards = w.hand.cards.map((c, i) => D(cardEl(c, 'slowflip'), t + 0.9 + i * 0.3));
        row.appendChild(h('div', { class: 'best' }, cards));
        t += 0.9 + 5 * 0.3 + 0.3;
      } else {
        row.appendChild(D(h('div', { class: 'hname stamp', text: '상대 모두 폴드' }), t + 0.3));
        t += 0.7;
        const rv = result.rev === w.pid ? (result.shown || []).find(x => x.pid === w.pid) : null;
        if (rv) {
          const cs = rv.cards.concat(rv.ups || []);
          row.appendChild(h('div', { class: 'best n' + cs.length }, cs.map((c, i) => D(cardEl(c, 'slowflip'), t + i * 0.2))));
          t += cs.length * 0.2 + 0.2;
        }
      }
      if (result.rev === w.pid) {
        row.appendChild(D(h('div', { class: 'rev-note sm', text: '패 공개' }), t));
      }
      row.appendChild(D(amt, t));
      countUp(amt, w.amount, t, slow ? 0.8 : 0.4);
      box.appendChild(row);
      t += 0.35;
    });
    const others = result.shown.filter(x => !result.winners.some(w => w.pid === x.pid));
    if (others.length) {
      box.appendChild(D(h('div', { class: 'others sm' }, others.map(o =>
        h('div', { class: 'orow' }, h('span', { class: 'who', text: o.name }), h('span', { class: 'mini n' + (o.cards.length + (o.ups || []).length) }, o.cards.concat(o.ups || []).map(c => cardEl(c))), h('span', { class: 'hn', text: o.hand ? o.hand.replace(/ \(.*\)/, '') : '' })))), t));
      t += 0.4;
    }
    if (canAsk) {
      box.appendChild(D(h('div', { class: 'ask sm' },
        h('div', { text: '내 승리 패를 공개할까요?' }),
        h('div', { class: 'ask-btns' },
          h('button', { class: 'yes', text: '공개하기', onclick: () => { sendAction({ type: 'show' }); } }),
          h('button', { class: 'no', text: '숨기기', onclick: () => { local.noShow = result.handNo; renderResult(result); } }))), t));
      t += 0.2;
    }
    box.appendChild(D(h('div', { class: 'next sm', text: S.autoNext ? '잠시 후 다음 핸드가 시작돼요' : '' }), t));
    veil.classList.remove('hidden');
    box.classList.remove('hidden');
  }
  /* ---------- 새 버전 알림 ---------- */
  // 같은 방의 누군가가 더 새 버전을 쓰면, 옛 버전 기기는 새 효과가 안 보이므로 새로고침한다
  let updateShown = false;
  function reloadFresh(v) {
    const q = new URLSearchParams(); if (code) q.set('r', code); if (devBroker) q.set('dev', devBroker); q.set('new', v);
    location.replace(location.pathname + '?' + q.toString());
  }
  function needUpdate(v) {
    let tried = 0; try { tried = Number(sessionStorage.getItem('allin.upd') || 0); } catch (e) {}
    const mine = S && E.player(S, me.pid);
    const idle = !mine || !mine.inHand || mine.folded || S.phase === 'waiting' || S.phase === 'result';
    if (tried < v && idle) { try { sessionStorage.setItem('allin.upd', String(v)); } catch (e) { return; } reloadFresh(v); return; }
    if (updateShown) return;
    updateShown = true;
    document.body.appendChild(h('button', { class: 'update-bar', text: '새 버전이 나왔어요 · 눌러서 새로고침', onclick: () => reloadFresh(v) }));
  }

  /* ---------- 패 공개 조롱 멘트 + 캐릭터 ---------- */
  // 자리 말풍선: 채팅과 조롱 멘트를 그 사람 자리 옆에 띄운다 (자리가 없으면 테이블 위쪽)
  function seatBubble(pid, kids, ms, cls) {
    const fx = $('fx');
    const pos = seatXY[pid] && S && E.player(S, pid) ? seatXY[pid] : { x: 50, y: 4 };
    [...fx.querySelectorAll('.sbub')].forEach(x => { if (x.dataset.pid === String(pid)) x.remove(); });
    const below = pos.y < 38;
    const al = pos.x < 30 ? 'l' : pos.x > 70 ? 'r' : 'c';
    const el = h('div', { class: `sbub ${below ? 'below' : 'above'} al-${al} ${cls || ''}`, style: `left:${pos.x}%;top:${pos.y}%` }, h('div', { class: 'sbub-in' }, kids));
    el.dataset.pid = String(pid);
    fx.appendChild(el);
    setTimeout(() => el.remove(), ms || 4000);
  }
  // 패를 공개하면 승자 자리에 캐릭터 + 조롱 멘트 말풍선
  function tauntBubble(result) {
    const w = result.winners.find(x => x.pid === result.rev);
    if (!w) return;
    const t = tauntParts(result, w);
    const ch = h('div', { class: 'mascot' }); ch.innerHTML = mascotSvg(t.mood);
    seatBubble(w.pid, [ch, h('span', { text: t.line })], 5200, 'taunt');
    buzz([60, 40, 60]);
  }
  const TAUNTS = {
    bluff: ['뻥카였지롱~ 🤭', '아무것도 없었는데… 속았지?', '이 패로 이겼네? 연기대상 감이지!', '블러핑 성공! 표정 관리 힘들었어~', '빈손으로 다 가져갑니다~'],
    strong: ['따라왔으면 큰일 났을걸?', '진짜 있었다니까~ 😎', '접길 잘했어, 인정!', '이건 못 이기지~ 미안!', '좋은 패는 숨길 수가 없네~'],
    any: ['이걸 접었어? 고마워~ 😎', '칩 잘 받아갑니다~ 감사!', '쫄았지? 쫄았네~', '수업료 감사합니다 🙏', '다음엔 끝까지 따라와 봐~', '폴드는 현명했어… 아마도?', '오늘 저녁은 내가 쏜다! (칩으로)']
  };
  // 모든 화면에서 같은 멘트·표정이 나오도록 핸드 번호와 이름으로 고름
  function tauntSeed(result, w) { let x = result.handNo * 131 + (result.time % 9973); for (const ch of String(w.pid)) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return x; }
  function tauntParts(result, w) {
    const seed = tauntSeed(result, w);
    const cat = w.hand ? w.hand.cat : null;
    const pool = (cat === 0 ? TAUNTS.bluff : cat != null && cat >= 2 ? TAUNTS.strong : []).concat(TAUNTS.any);
    return { line: pool[seed % pool.length], mood: cat === 0 ? 2 : (seed >> 3) % 3 };
  }
  // 직접 그린 캐릭터 "칩돌이": 포커 칩 얼굴. 표정 0 선글라스, 1 윙크 메롱, 2 킥킥 웃음
  function mascotSvg(mood) {
    const eyes = mood === 0
      ? '<rect x="22" y="38" width="24" height="13" rx="5" fill="#111"/><rect x="54" y="38" width="24" height="13" rx="5" fill="#111"/><rect x="44" y="41" width="12" height="3" fill="#111"/><rect x="25" y="40" width="7" height="3" rx="1.5" fill="#fff" opacity=".7"/><rect x="57" y="40" width="7" height="3" rx="1.5" fill="#fff" opacity=".7"/>'
      : mood === 1
        ? '<circle cx="35" cy="44" r="5.5" fill="#111"/><circle cx="37" cy="42" r="1.8" fill="#fff"/><path d="M57 45 q8 -8 16 0" fill="none" stroke="#111" stroke-width="4" stroke-linecap="round"/>'
        : '<path d="M27 46 q8 -9 16 0" fill="none" stroke="#111" stroke-width="4" stroke-linecap="round"/><path d="M57 46 q8 -9 16 0" fill="none" stroke="#111" stroke-width="4" stroke-linecap="round"/>';
    const mouth = mood === 0
      ? '<path d="M36 64 q16 10 30 -4" fill="none" stroke="#111" stroke-width="4" stroke-linecap="round"/>'
      : mood === 1
        ? '<path d="M34 60 q16 14 32 0 z" fill="#111"/><path d="M46 66 q6 12 12 0 z" fill="#ff6b81"/>'
        : '<path d="M32 58 q18 20 36 0 z" fill="#111"/><path d="M38 60 h24 v4 h-24 z" fill="#fff"/>';
    return '<svg viewBox="0 0 100 100" width="100%" height="100%" aria-hidden="true">' +
      '<circle cx="50" cy="50" r="46" fill="#e0475b" stroke="#fff" stroke-width="4"/>' +
      [0, 45, 90, 135, 180, 225, 270, 315].map(a => `<rect x="46" y="4" width="8" height="12" rx="2" fill="#fff" transform="rotate(${a} 50 50)"/>`).join('') +
      '<circle cx="50" cy="50" r="33" fill="#ffd66b" stroke="#b8860b" stroke-width="2"/>' +
      '<circle cx="27" cy="57" r="5" fill="#ff9aa8" opacity=".8"/><circle cx="73" cy="57" r="5" fill="#ff9aa8" opacity=".8"/>' +
      eyes + mouth + '</svg>';
  }

  function countUp(el, target, delaySec, durSec) {
    const start = performance.now() + delaySec * 1000;
    const step = now => {
      if (!el.isConnected) return;
      const k = Math.max(0, Math.min(1, (now - start) / (durSec * 1000)));
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = `+${fmt(Math.round(target * e))} 칩`;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /* ---------- 족보 확률 ---------- */
  const CATS = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시'];
  let oddsOpen = store.get('odds', false), oddsCache = { key: '', probs: null };
  // 마지막 카드까지 받았을 때 내 최종 족보가 될 확률 (남은 카드 1~2장은 전부 계산, 그 이상은 표본 추정)
  function handOdds(cards, need, dead) {
    const key = cards.join('') + '|' + need + '|' + dead.join('');
    if (oddsCache.key === key) return oddsCache.probs;
    const used = new Set(cards.concat(dead));
    const deck = E.newDeck().filter(c => !used.has(c));
    const cnt = new Array(9).fill(0); let n = 0;
    const tally = extra => { cnt[E.best5(cards.concat(extra)).score[0]]++; n++; };
    if (need <= 0) tally([]);
    else if (need === 1) deck.forEach(c => tally([c]));
    else if (need === 2) { for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) tally([deck[i], deck[j]]); }
    else {
      for (let it = 0; it < 2500; it++) {
        for (let i = 0; i < need; i++) { const j = i + Math.floor(Math.random() * (deck.length - i)); const t = deck[i]; deck[i] = deck[j]; deck[j] = t; }
        tally(deck.slice(0, need));
      }
    }
    oddsCache = { key, probs: cnt.map(c => c / n) };
    return oddsCache.probs;
  }
  function renderOdds(cards, folded) {
    const panel = $('oddsPanel');
    const game = S ? E.gameOf(S) : 'holdem';
    if (!oddsOpen || cards.length < 2 || !S || game === 'draw' || S.phase === 'waiting' || S.phase === 'result') { panel.classList.add('hidden'); return; }
    const need = Math.max(0, 7 - cards.length);
    // 세븐포커: 다른 사람의 오픈 카드는 내가 받을 수 없는 카드
    const dead = [];
    if (game === 'seven') Object.keys(S.ups || {}).forEach(pid => { if (pid !== me.pid) dead.push(...S.ups[pid]); });
    const probs = handOdds(cards, need, dead);
    const cur = cards.length >= 5 ? E.best5(cards).score[0] : E.partScore(cards)[0];
    panel.textContent = '';
    panel.appendChild(h('div', { class: 'odds-head' },
      h('b', { text: need === 0 ? '최종 족보' : (game === 'seven' ? '7장까지 내 족보 확률' : '리버까지 내 족보 확률') }),
      h('button', { text: '✕', 'aria-label': '닫기', onclick: () => { oddsOpen = false; store.set('odds', false); renderDock(E.player(S, me.pid)); } })));
    for (let c = 8; c >= 0; c--) {
      const p = probs[c];
      if (!p) continue;
      const pct = p * 100;
      const txt = pct >= 99.95 ? '100%' : pct < 0.1 ? '<0.1%' : pct.toFixed(1) + '%';
      panel.appendChild(h('div', { class: 'odds-row' + (c === cur ? ' cur' : '') },
        h('span', { class: 'nm', text: CATS[c] }),
        h('span', { class: 'bar' }, h('i', { style: `width:${Math.max(2, pct).toFixed(1)}%` })),
        h('span', { class: 'pc', text: txt })));
    }
    panel.appendChild(h('div', { class: 'odds-note', text: (need >= 3 ? '남은 카드가 많아 추정값이에요. ' : '') + (folded ? '폴드한 패 기준이에요.' : '노란 줄이 지금 내 족보예요.') }));
    panel.classList.remove('hidden');
  }

  function renderDock(mine) {
    const info = $('myInfo'); info.textContent = '';
    const acts = $('actions');
    if (!mine) {
      $('oddsPanel').classList.add('hidden');
      info.appendChild(h('div', { class: 'meta' }, '관전 중 · ', h('b', { text: me.name })));
      acts.textContent = '';
      acts.appendChild(h('div', { class: 'msg', text: S.players.length >= E.MAX_SEATS ? '자리가 꽉 찼어요. 관전 중이에요' : '빈 자리를 눌러 게임에 참여하세요' }));
      return;
    }
    const game = E.gameOf(S);
    const inPlay = mine.inHand && S.phase !== 'waiting';
    const hole = inPlay ? (S.shown[me.pid] || E.getHole(S, me.pid)) : [];
    const myUps = inPlay ? ((S.ups && S.ups[me.pid]) || []) : [];
    const all = hole.concat(myUps, inPlay ? S.board : []);
    // 카드 고르기: 드로우 교환(여러 장) / 세븐포커 오픈(1장)
    const picking = inPlay && !mine.folded && hole.length ? ((S.phase === 'draw' && S.turn === me.pid) ? 'draw' : (S.phase === 'open' && !mine.opened) ? 'open' : null) : null;
    const pk = picking ? `${S.handNo}:${S.phase}:${S.turnSeq}` : '';
    if (pk !== pickKey) { pickKey = pk; pickSel.clear(); }
    if (hole.length) {
      const els = hole.map((c, i) => {
        const el = cardEl(c, (mine.folded ? 'dim ' : '') + (picking && pickSel.has(i) ? 'sel' : ''));
        if (picking) el.addEventListener('click', () => {
          if (picking === 'open') { const had = pickSel.has(i); pickSel.clear(); if (!had) pickSel.add(i); }
          else if (pickSel.has(i)) pickSel.delete(i); else pickSel.add(i);
          renderDock(mine);
        });
        return el;
      }).concat(myUps.map(c => cardEl(c, 'up' + (mine.folded ? ' dim' : ''))));
      info.appendChild(h('div', { class: 'mycards n' + els.length + (picking ? ' picking' : '') }, els));
    }
    let hn = null;
    if (all.length >= 5) { const b = E.best5(all); if (b) hn = b.name; }
    else if (game === 'holdem' && hole.length === 2) hn = hole[0][0] === hole[1][0] ? '포켓 페어' : null;
    else if (all.length >= 2) { const c = E.partScore(all)[0]; hn = c ? CATS[c] : null; }
    info.appendChild(h('div', { class: 'meta' },
      h('b', { text: mine.name }), ` · 칩 ${fmt(mine.stack)}`,
      walletOf(mine) != null ? h('span', { class: 'coin-chip', text: `뱅크 ${fmt(walletOf(mine))}` }) : null,
      canSettle(mine) ? h('button', { class: 'settle-btn', text: '🏆 정산 받기', onclick: askSettle }) : null,
      hn ? h('span', { class: 'hn', text: hn }) : null));
    if (hole.length && game !== 'draw') info.appendChild(h('button', { class: 'odds-btn' + (oddsOpen ? ' on' : ''), text: '📊 확률',
      onclick: () => { oddsOpen = !oddsOpen; store.set('odds', oddsOpen); renderDock(mine); } }));
    renderOdds(all, mine.folded);

    if (picking) {
      acts.dataset.sig = '';
      acts.textContent = '';
      const n = pickSel.size;
      if (picking === 'draw') {
        acts.appendChild(h('button', { class: 'act ' + (n ? 'raise' : 'call'), style: 'grid-column:1/-1',
          onclick: () => { sendAction({ type: 'draw', idx: [...pickSel] }); } },
          n ? `${n}장 교환하기` : '교환 없이 스테이', h('small', { text: '바꿀 카드를 위에서 눌러 고르세요 (최대 5장)' })));
      } else {
        acts.appendChild(h('button', { class: 'act raise', style: 'grid-column:1/-1', disabled: !n,
          onclick: () => { if (pickSel.size) sendAction({ type: 'open', i: [...pickSel][0] }); } },
          n ? '이 카드 오픈하기' : '오픈할 카드 1장을 위에서 누르세요', h('small', { text: '나머지 2장은 나만 봐요' })));
      }
      return;
    }

    const L = E.legal(S, me.pid);
    const sig = L ? `${S.turnSeq}|${raiseOpen}` : `${S.phase}|${S.turn}|${mine.stack}|${mine.sitOut}|${mine.folded}`;
    if (acts.dataset.sig === sig && L) return; // 슬라이더 조작 중 다시 그리지 않음
    acts.dataset.sig = sig;
    acts.textContent = '';
    if (!L) {
      let msg;
      const tp = S.turn && E.player(S, S.turn);
      if (mine.stack === 0 && !mine.inHand) {
        acts.appendChild(h('button', { class: 'act raise', style: 'grid-column:1/-1', onclick: () => sendAction({ type: 'rebuy' }) }, `뱅크에서 칩 꺼내기 (+${fmt(walletOf(mine) > 0 ? Math.min(S.settings.stack, walletOf(mine)) : S.settings.stack)} 칩)`));
        return;
      }
      if (mine.sitOut) {
        acts.appendChild(h('button', { class: 'act call', style: 'grid-column:1/-1', onclick: () => sendAction({ type: 'sitout', val: false }) }, '자리로 돌아오기'));
        return;
      }
      if (mine.leaving) msg = '이번 핸드가 끝나면 자리에서 일어나요';
      else if (S.phase === 'waiting') msg = '게임 시작을 기다리는 중';
      else if (S.phase === 'result') msg = '핸드 종료';
      else if (mine.inHand && mine.folded) msg = '폴드했어요 · 다음 핸드를 기다려요';
      else if (!mine.inHand) msg = '다음 핸드부터 참여해요';
      else if (S.runout) msg = '카드 공개 중';
      else if (S.phase === 'open') msg = '다른 사람이 오픈 카드를 고르는 중';
      else if (S.phase === 'draw' && tp) msg = `${tp.name} 님이 카드 교환 중`;
      else if (tp) msg = `${tp.name} 님 차례`;
      else msg = '';
      acts.appendChild(h('div', { class: 'msg', text: msg }));
      return;
    }
    if (!raiseOpen) {
      acts.appendChild(h('button', { class: 'act fold', onclick: () => sendAction({ type: 'fold' }) }, '폴드'));
      if (L.canCheck) acts.appendChild(h('button', { class: 'act call', onclick: () => sendAction({ type: 'check' }) }, '체크'));
      else acts.appendChild(h('button', { class: 'act call', onclick: () => sendAction({ type: 'call' }) }, L.toCall >= L.stack ? '올인 콜' : '콜', h('small', { text: fmt(L.toCall) })));
      if (L.canRaise) {
        acts.appendChild(h('button', { class: 'act raise', onclick: () => { raiseOpen = true; raiseVal = L.minTo; renderDock(mine); } }, S.curBet === 0 ? '벳' : '레이즈', h('small', { text: L.minTo >= L.maxTo ? '올인' : fmt(L.minTo) + '~' })));
      } else acts.appendChild(h('button', { class: 'act raise', disabled: true }, '레이즈'));
      return;
    }
    // 레이즈 패널
    const step = S.settings.bb;
    const clamp = v => Math.max(L.minTo, Math.min(L.maxTo, Math.round(v)));
    raiseVal = clamp(raiseVal);
    const amt = h('input', { class: 'amt', type: 'number', inputmode: 'numeric', pattern: '[0-9]*', min: L.minTo, max: L.maxTo, step: 1, value: raiseVal, 'aria-label': '레이즈 금액' });
    const range = h('input', { type: 'range', min: L.minTo, max: L.maxTo, step: 1, value: raiseVal });
    const goBtn = h('button', { class: 'act raise' });
    const upd = (fromInput) => { if (!fromInput) amt.value = raiseVal; range.value = raiseVal; goBtn.textContent = raiseVal >= L.maxTo ? `올인 ${fmt(raiseVal)}` : `${S.curBet === 0 ? '벳' : '레이즈'} ${fmt(raiseVal)}`; };
    range.addEventListener('input', () => { raiseVal = clamp(Number(range.value)); upd(); });
    // 숫자 직접 입력: 입력 중엔 그대로 두고, 끝나면 최소~최대 사이로 맞춤
    amt.addEventListener('focus', () => amt.select());
    amt.addEventListener('input', () => {
      const v = Math.floor(Number(amt.value));
      if (v) { raiseVal = Math.max(L.minTo, Math.min(L.maxTo, v)); upd(true); }
      if (v > L.maxTo) { amt.value = L.maxTo; }
    });
    amt.addEventListener('blur', () => { raiseVal = clamp(Number(amt.value) || L.minTo); upd(); });
    amt.addEventListener('keydown', e => { if (e.key === 'Enter') { amt.blur(); goBtn.click(); } });
    const potAfterCall = L.pot + L.toCall;
    const presets = [
      ['최소', L.minTo], ['½ 팟', S.curBet + potAfterCall / 2], ['팟', S.curBet + potAfterCall], ['올인', L.maxTo]
    ];
    goBtn.onclick = () => {
      raiseVal = clamp(Number(amt.value) || raiseVal); sendAction(raiseVal >= L.maxTo ? { type: 'allin' } : { type: 'raise', to: raiseVal }); raiseOpen = false; };
    acts.appendChild(h('div', { class: 'raise-panel' },
      h('div', { class: 'presets' }, presets.map(([lbl, v]) => h('button', { onclick: () => { raiseVal = clamp(v); upd(); } }, lbl))),
      h('div', { class: 'row' },
        h('button', { class: 'step', text: '−', onclick: () => { raiseVal = clamp(raiseVal - step); upd(); } }),
        range,
        h('button', { class: 'step', text: '+', onclick: () => { raiseVal = clamp(raiseVal + step); upd(); } }),
        amt),
      h('div', { class: 'go' },
        h('button', { class: 'act', text: '취소', onclick: () => { raiseOpen = false; acts.dataset.sig = ''; renderDock(mine); } }),
        goBtn)));
    upd();
  }

  function renderMenu(mine) {
    const m = $('menu');
    m.querySelector('[data-act=sitout]').textContent = mine && mine.sitOut ? '자리로 돌아오기' : '잠깐 자리 비우기';
    m.querySelector('[data-act=sitout]').disabled = !mine;
    m.querySelector('[data-act=rebuy]').disabled = !(mine && mine.stack === 0);
    m.querySelector('[data-act=leave]').disabled = !mine;
    m.querySelector('[data-act=leave]').textContent = mine && mine.leaving ? '일어서기 취소' : '일어서기';
    const sb = $('standBtn');
    sb.classList.toggle('hidden', !mine);
    sb.classList.toggle('on', !!(mine && mine.leaving));
    sb.textContent = mine && mine.leaving ? '일어서기 취소' : '일어서기';
    m.querySelectorAll('[data-act=addbot]').forEach(b => { b.disabled = !mine || S.players.length >= E.MAX_SEATS; });
    m.querySelector('[data-act=kickbot]').disabled = !S.players.some(p => p.bot);
    m.querySelectorAll('[data-act=game]').forEach(b => {
      const on = b.dataset.game === (E.GAMES[S.settings.game] ? S.settings.game : 'holdem');
      b.textContent = (on ? '✓ ' : '　') + E.GAMES[b.dataset.game];
      b.classList.toggle('on', on); b.disabled = !mine;
    });
  }

  /* ---------- 채팅 ---------- */
  const chatLog = [], seenChat = new Set();
  let lastChatAt = 0, chatUnread = 0;
  const QUICK = ['👍', '😂', '😭', '😡', '🙏', 'ㅋㅋㅋ', '나이스!', 'GG'];
  function sendChat(text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!text || !S) return false;
    const now = Date.now();
    if (now - lastChatAt < 700) { toast('조금만 천천히 보내주세요'); return false; }
    lastChatAt = now;
    const m = { id: uid(), pid: me.pid, name: me.name, text, t: now };
    if (!publish('c', m)) { toast('연결이 끊겼어요. 다시 연결 중…'); return false; }
    onChat(m);
    return true;
  }
  function onChat(m) {
    if (!m || !m.id || typeof m.text !== 'string' || seenChat.has(m.id)) return;
    seenChat.add(m.id); if (seenChat.size > 400) seenChat.clear();
    const text = m.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!text) return;
    const seated = S && E.player(S, m.pid);
    const name = seated ? seated.name : String(m.name || '관전자').slice(0, 12);
    chatLog.push({ name, text, mine: m.pid === me.pid });
    if (chatLog.length > 30) chatLog.shift();
    const big = [...text].length <= 3 && !/[0-9A-Za-z가-힣ㄱ-ㅎ]/.test(text);
    seatBubble(seated ? m.pid : 'spec', [seated ? null : h('small', { text: name + ' (관전)' }), h('span', { class: big ? 'big' : '', text })], 4200, 'chat');
    if ($('chatBar').classList.contains('hidden') && m.pid !== me.pid) { chatUnread++; }
    renderChat();
  }
  function renderChat() {
    const open = !$('chatBar').classList.contains('hidden');
    if (open) chatUnread = 0;
    const btn = $('chatBtn');
    btn.textContent = '💬'; if (chatUnread) btn.appendChild(h('i', { text: chatUnread > 9 ? '9+' : chatUnread }));
    if (!open) return;
    const log = $('chatLog'); log.textContent = '';
    if (!chatLog.length) log.appendChild(h('div', { class: 'none', text: '아직 대화가 없어요' }));
    chatLog.slice(-8).forEach(c => log.appendChild(h('div', { class: c.mine ? 'mine' : '' }, h('b', { text: c.name }), ' ' + c.text)));
    log.scrollTop = log.scrollHeight;
  }
  $('chatQuick').append(...QUICK.map(q => h('button', { text: q, onclick: () => sendChat(q) })));
  $('chatBtn').onclick = () => { $('chatBar').classList.toggle('hidden'); renderChat(); if (!$('chatBar').classList.contains('hidden') && window.matchMedia('(pointer: fine)').matches) $('chatInput').focus(); };
  const submitChat = () => { const i = $('chatInput'); if (sendChat(i.value)) i.value = ''; };
  $('chatSend').onclick = submitChat;
  $('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitChat(); } });

  // 봇 설정 창: AI 수준 바꾸기 / 내보내기
  let botSheetPid = null;
  const BOT_DESC = { easy: '대충 보고 자주 따라와요', normal: '승률을 계산해서 쳐요', hard: '더 정확히 계산하고 큰 베팅은 조심해요' };
  function openBotSheet(pid) { botSheetPid = pid; $('botModal').classList.remove('hidden'); renderBotSheet(); }
  function closeBotSheet() { botSheetPid = null; $('botModal').classList.add('hidden'); }
  function renderBotSheet() {
    const p = S && botSheetPid && E.player(S, botSheetPid);
    if (!p || !p.bot) { closeBotSheet(); return; }
    const cur = Bot.levelOf(p);
    const body = $('botBody'); body.textContent = '';
    $('botTitle').textContent = '🤖 ' + p.name.replace(/^봇 /, '') + ' · AI 수준';
    Object.keys(Bot.LEVELS).forEach(lv => body.appendChild(h('button', { class: 'lv-opt' + (lv === cur ? ' on' : ''),
      onclick: () => { sendAction({ type: 'botlevel', target: p.pid, level: lv }); } },
      h('b', { text: (lv === cur ? '✓ ' : '') + Bot.LEVELS[lv] }), h('small', { text: BOT_DESC[lv] }))));
    body.appendChild(h('button', { class: 'lv-opt out', text: '이 봇 내보내기', onclick: () => { sendAction({ type: 'kickbot', target: p.pid }); closeBotSheet(); } }));
  }
  $('botClose').onclick = closeBotSheet;
  $('botModal').addEventListener('click', e => { if (e.target === $('botModal')) closeBotSheet(); });

  // 타이머 바
  function tick() {
    if (!S || !S.turn || !(S.settings.turnSecs > 0)) return;
    const el = document.querySelector('[data-timer]');
    if (!el) return;
    const left = Math.max(0, 1 - (Date.now() - local.turnAt) / (S.settings.turnSecs * 1000));
    el.style.transform = `scaleX(${left})`;
    el.style.background = left < 0.25 ? 'var(--red)' : '';
  }
  setInterval(tick, 200);

  /* ---------- 메뉴 & 버튼 ---------- */
  $('menuBtn').onclick = e => { e.stopPropagation(); $('menu').classList.toggle('hidden'); };
  document.addEventListener('click', e => { if (!$('menu').contains(e.target)) $('menu').classList.add('hidden'); });
  $('menu').addEventListener('click', e => {
    const act = e.target.dataset && e.target.dataset.act;
    if (!act) return;
    $('menu').classList.add('hidden');
    const mine = S && E.player(S, me.pid);
    if (act === 'sitout' && mine) sendAction({ type: 'sitout', val: !mine.sitOut });
    if (act === 'rebuy') sendAction({ type: 'rebuy' });
    if (act === 'addbot') sendAction({ type: 'addbot', level: e.target.dataset.level || 'normal' });
    if (act === 'kickbot') sendAction({ type: 'kickbot' });
    if (act === 'game') sendAction({ type: 'setgame', game: e.target.dataset.game });
    if (act === 'leave' && mine) standUp();
    if (act === 'rename') {
      const n = (prompt('새 닉네임', me.name) || '').trim();
      if (n) { me.name = n.slice(0, 12); store.set('name', me.name); $('nick').value = me.name; if (mine) sendAction({ type: 'rename', name: me.name }); sendPing(true); }
    }
    if (act === 'exit') exitRoom();
  });
  function standUp() {
    const mine = S && E.player(S, me.pid);
    if (!mine) return;
    if (mine.leaving) toast('일어서기를 취소했어요');
    else if (busyInHand(S, mine)) toast('이번 핸드가 끝나면 자리에서 일어나요', 2600);
    else toast('자리에서 일어났어요. 빈 자리를 누르면 다시 앉아요', 2600);
    sendAction({ type: 'standup' });
  }
  $('standBtn').onclick = standUp;
  $('backBtn').onclick = () => { if (confirm('방에서 나갈까요? 같은 코드로 다시 들어오면 새로 앉을 수 있어요.')) exitRoom(); };
  function exitRoom() {
    // 자리에서 일어나고 나서 연결을 끊는다
    if (S && E.player(S, me.pid)) {
      sendAction({ type: 'leave' });
      const cs = clients; clients = [];
      setTimeout(() => cs.forEach(c => { try { c.end(false); } catch (e) {} }), 1200);
    }
    connGen++; closeAll(); clearTimeout(joinTimer);
    S = null; code = null;
    window.history.replaceState(null, '', location.pathname);
    $('game').classList.add('hidden'); $('lobby').classList.remove('hidden');
    $('result').classList.add('hidden');
    renderRecent();
  }
  $('codeBtn').onclick = share;
  function inviteUrl() {
    const q = new URLSearchParams(); q.set('r', code); if (devBroker) q.set('dev', devBroker);
    return location.origin + location.pathname + '?' + q.toString();
  }
  async function share() {
    const url = inviteUrl();
    const text = `올인 라운지 포커 테이블에 앉으세요! 방 코드 ${code}`;
    if (navigator.share) { try { await navigator.share({ title: '올인 라운지', text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text + ' ' + url); toast('초대 링크를 복사했어요'); }
    catch (e) { prompt('이 링크를 친구에게 보내주세요', url); }
  }

  /* ---------- 기록 ---------- */
  let histTab = 'hands';
  $('histBtn').onclick = () => { $('histModal').classList.remove('hidden'); renderHistory(); };
  const closeHist = () => { $('histModal').classList.add('hidden'); setSeasonView(null); };
  $('histClose').onclick = closeHist;
  $('histModal').addEventListener('click', e => { if (e.target === $('histModal')) closeHist(); });
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
    histTab = t.dataset.tab;
    document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x === t));
    renderHistory();
  });

  function renderHistory() {
    const body = $('histBody'); body.textContent = '';
    if (histTab !== 'season') setSeasonView(null);
    if (histTab === 'rank') return renderRank(body);
    if (histTab === 'season') return renderSeason(body);
    if (!history.length) { body.appendChild(h('div', { class: 'empty-note', text: '아직 끝난 핸드가 없어요' })); return; }
    history.forEach(r => {
      const w = r.winners[0] || {};
      const names = r.winners.map(x => x.name).join(', ');
      const det = h('div', { class: 'hdet hidden' });
      const row = h('div', { class: 'hrow' },
        h('button', { class: 'hsum', onclick: () => { if (!det.childNodes.length) fillDetail(det, r); det.classList.toggle('hidden'); } },
          h('span', { class: 'no', text: '#' + r.handNo }),
          h('span', { class: 'txt' }, h('b', { text: `🏆 ${names}` }), h('span', { text: (r.game && r.game !== 'holdem' ? E.GAMES[r.game] + ' · ' : '') + (w.hand ? w.hand.name : '상대 모두 폴드') })),
          h('span', { class: 'pt' }, h('div', { text: `팟 ${fmt(r.pot)}` }), h('div', { text: new Date(r.time).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) }))),
        cardStrip(r),
        det);
      body.appendChild(row);
    });
  }
  // 목록에서 바로 보이는 카드 줄: 승자 패 / 보드 / 내 패
  function handCards(r, pid) {
    const p = (r.players || []).find(x => x.pid === pid);
    const ups = (p && p.ups) || [];
    if (p && p.cards) return p.cards.concat(ups);
    if (pid === me.pid && myHoles[r.handNo]) return myHoles[r.handNo];
    return ups.length ? [null, null].concat(ups) : null;
  }
  function cardStrip(r) {
    const w = r.winners[0] || {};
    const best = w.hand ? w.hand.cards : [];
    const strip = h('div', { class: 'hcards' });
    const wc = handCards(r, w.pid);
    strip.appendChild(h('div', { class: 'grp' }, h('small', { text: '승자' }),
      h('span', { class: 'mini' }, wc ? wc.map(c => cardEl(c, best.includes(c) ? 'hl' : '')) : [cardEl(null), cardEl(null)])));
    if (r.board && r.board.length) strip.appendChild(h('div', { class: 'grp' }, h('small', { text: '보드' }),
      h('span', { class: 'mini' }, r.board.map(c => cardEl(c, best.length ? (best.includes(c) ? 'hl' : 'dim') : '')))));
    const mine = w.pid !== me.pid ? handCards(r, me.pid) : null;
    if (mine) strip.appendChild(h('div', { class: 'grp' }, h('small', { text: '내 패' }), h('span', { class: 'mini' }, mine.map(c => cardEl(c)))));
    return strip;
  }
  // 로그 문장 속 카드 코드(As, Td…)를 카드 그림으로
  function logLine(text) {
    const el = h('div', { class: 'logline' });
    String(text).split(/(\b[2-9TJQKA][shdc]\b)/).forEach(part => {
      if (/^[2-9TJQKA][shdc]$/.test(part)) el.appendChild(cardEl(part, 'tiny'));
      else if (part) el.appendChild(document.createTextNode(part));
    });
    return el;
  }
  function fillDetail(det, r) {
    if (r.board && r.board.length) det.appendChild(h('div', { class: 'boardline' }, r.board.map(c => cardEl(c))));
    else if (!r.game || r.game === 'holdem') det.appendChild(h('div', { class: 'stat-note', text: '보드 오픈 전에 끝났어요' }));
    const winSet = new Set(r.winners.map(w => w.pid));
    (r.players || []).slice().sort((a, b) => b.net - a.net).forEach(p => {
      const sh = (r.shown || []).find(x => x.pid === p.pid);
      det.appendChild(h('div', { class: 'prow' },
        h('span', { class: 'mini' }, (handCards(r, p.pid) || [null, null]).map(c => cardEl(c, c && p.folded ? 'dim' : ''))),
        h('span', { class: 'nm' }, (winSet.has(p.pid) ? '🏆 ' : '') + p.name, h('small', { text: sh && sh.hand ? sh.hand : (p.folded ? '폴드' : '') })),
        h('span', { class: p.net > 0 ? 'plus' : p.net < 0 ? 'minus' : '', text: (p.net > 0 ? '+' : '') + fmt(p.net) })));
    });
    if (r.pots && r.pots.length > 1) det.appendChild(h('div', { class: 'stat-note', text: r.pots.map((p, i) => `${i === 0 ? '메인' : '사이드' + i} 팟 ${fmt(p.amount)} → ${p.winners.join(', ')}`).join(' · ') }));
    if (r.log && r.log.length) det.appendChild(h('div', { class: 'log' }, r.log.map(logLine)));
  }
  function renderRank(body) {
    if (!S) { body.appendChild(h('div', { class: 'empty-note', text: '게임 정보가 없어요' })); return; }
    const rows = new Map();
    Object.keys(S.bank || {}).forEach(pid => { const b = S.bank[pid]; rows.set(pid, { pid, name: b.name || nameFromHistory(pid) || '떠난 플레이어', net: b.net || 0, here: false, bot: b.bot }); });
    S.players.forEach(p => {
      const r = rows.get(p.pid) || { pid: p.pid, net: 0 };
      r.name = p.name; r.here = true; r.bot = p.bot; r.stack = p.stack; r.rebuys = p.rebuys || 0;
      r.net += p.stack - (p.buyin || S.settings.stack) - S.settings.stack * r.rebuys;
      rows.set(p.pid, r);
    });
    const list = [...rows.values()];
    list.forEach(r => { r.wins = history.filter(x => x.winners.some(w => w.pid === r.pid)).length; const sp = r.here && E.player(S, r.pid); r.coins = r.bot ? null : (sp ? walletOf(sp) : coinOf(r.name)); });
    list.sort((a, b) => b.net - a.net);
    body.appendChild(h('div', { class: 'stat-title', text: '이 방 순위' }));
    body.appendChild(h('table', { class: 'rank-table' },
      h('tr', null, h('th', { text: '#' }), h('th', { text: '이름' }), h('th', { text: '칩' }), h('th', { text: '승' }), h('th', { text: '손익' }), h('th', { text: '뱅크' }), h('th', { text: '승률' }), h('th', { text: '정산' }), h('th', { text: '올인' })),
      list.map((r, i) => h('tr', null,
        h('td', { text: i + 1 }), h('td', { text: r.name + (r.pid === me.pid ? ' (나)' : '') + (r.here ? '' : ' · 떠남') }),
        h('td', { text: r.here ? fmt(r.stack) : '-' }), h('td', { text: r.wins }),
        h('td', { class: r.net > 0 ? 'plus' : r.net < 0 ? 'minus' : '', text: (r.net > 0 ? '+' : '') + fmt(r.net) }),
        h('td', { class: 'coin', text: r.coins == null ? (r.bot ? '-' : '…') : fmt(r.coins) }),
        h('td', { text: r.bot || winRateOf(r.name) == null ? '-' : winRateOf(r.name) + '%' }),
        h('td', { text: r.bot ? '-' : settlesOf(r.name) }), h('td', { text: r.bot ? '-' : bustsOf(r.name) })))));
    body.appendChild(h('div', { class: 'stat-note', text: `칩 = 지금 이 판에 들고 있는 칩, 손익 = 이 방에서 따거나 잃은 칩, 뱅크 = 닉네임별로 테이블 밖에 보관된 칩이에요. 새 닉네임은 뱅크 ${fmt(NEW_COINS + BANK_OFF)}으로 시작하고, 앉을 때 방의 시작 칩만큼 뱅크에서 꺼내 와요. 뱅크와 칩의 합이 ${fmt(SETTLE_OVER)}을 넘으면 정산(${fmt(BANK_UNIT)}칩 차감, 정산 +1)을 받을 수 있고, 뱅크와 칩을 모두 잃으면 뱅크에 ${fmt(BANK_UNIT)}칩이 충전돼요(올인 +1). 지금까지 ${history.length}핸드 진행.` }));
  }
  // 전체 기록: 모든 닉네임의 순위
  let seasonPick = null;
  function renderSeason(body) {
    // 시즌제는 폐지: 기록은 한 곳에 계속 쌓인다 (예전에 시즌이 바뀌어 있었다면 그 저장 위치를 그대로 이어 씀)
    seasonPick = season.cur;
    setSeasonView(seasonPick);
    body.appendChild(h('div', { class: 'stat-title', text: '전체 닉네임 기록' }));
    // 순위: 정산으로 빠진 칩과 올인으로 충전된 칩을 되돌려 계산한 실제 성적 순
    const score = r => r.coins + BANK_UNIT * ((r.settles || 0) - (r.busts || 0));
    const list = Object.keys(seasonView.recs).map(k => seasonView.recs[k]).sort((a, b) => score(b) - score(a));
    if (!list.length) body.appendChild(h('div', { class: 'empty-note', text: '저장된 기록이 아직 없어요' }));
    else body.appendChild(h('table', { class: 'rank-table' },
      h('tr', null, h('th', { text: '#' }), h('th', { text: '닉네임' }), h('th', { text: '뱅크+칩' }), h('th', { text: '정산' }), h('th', { text: '올인' }), h('th', { text: '승률' }), h('th', { text: '판수' })),
      list.map((r, i) => h('tr', null,
        h('td', { text: i + 1 }), h('td', { text: String(r.name || '?').slice(0, 12) + (r.name === me.name ? ' (나)' : '') }),
        h('td', { class: 'coin', text: fmt(r.coins + BANK_OFF) }), h('td', { text: r.settles || 0 }), h('td', { text: r.busts || 0 }),
        h('td', { text: r.hands > 0 ? Math.round((r.wins || 0) / r.hands * 100) + '%' : '-' }), h('td', { text: r.hands || 0 })))));
    body.appendChild(h('div', { class: 'stat-note', text: '모든 방의 기록을 닉네임별로 합친 순위예요. 뱅크+칩은 뱅크와 지금 테이블에 들고 있는 칩의 합이고, 순위는 정산과 올인 횟수까지 반영한 성적 순이에요. 한 판도 안 친 닉네임은 뱅크 10,000에서 시작하며 목록에는 첫 판 이후에 나와요.' }));
    body.appendChild(h('a', { class: 'season-link', href: 'coins.html', target: '_blank', rel: 'noopener', text: '기록 페이지 크게 보기' }));
  }
  function nameFromHistory(pid) {
    for (const r of history) { const p = (r.players || []).find(x => x.pid === pid); if (p) return p.name; }
    return null;
  }

  /* ---------- 화면 꺼짐 방지 ---------- */
  let wakeLock = null;
  async function requestWakeLock() {
    try { if ('wakeLock' in navigator && !wakeLock && code) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && code) {
      requestWakeLock();
      clients.forEach(c => { if (!c.connected) { try { c.reconnect(); } catch (e) {} } });
      sendPing(true);
    }
  });

  // URL로 들어왔고 닉네임이 있으면 입장 버튼 강조
  // 전에 들어갔던 방 링크로 다시 열면 바로 입장 (새로고침/폰 잠금 후 복귀)
  if (urlCode && me.name) {
    if (store.get('recent', []).some(r => r.code === urlCode)) enterRoom(urlCode, false);
    else $('joinBtn').focus();
  }
  window.__allin = { get S() { return S; }, me, isLeader, peers, coinOf, recOf };
})();
