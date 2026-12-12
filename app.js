import * as C from './core.js';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
const $ = (s, r) => (r || document).querySelector(s);
const now = () => performance.now();
const clamp = C.clamp;
const uid = () => Math.random().toString(36).slice(2, 8);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomCode = () => Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
const PCOLORS = ['#7de2ff', '#ffd166', '#b39bff', '#68e6a8', '#ff8fa3', '#ffa552', '#8fd3ff', '#f7a1ff'];

const S = {
  myId: uid(),
  name: '',
  room: '',
  isHost: false,
  solo: false,
  net: null,
  match: null,          // authoritative match (host + solo)
  snap: null,           // latest snapshot (client) or derived view (host)
  prevSnap: null,
  snapAt: 0,
  prevSnapAt: 0,
  phase: 'start',
  pos: { x: 0, y: 0 },
  facing: 0,
  aimOffset: 0,
  orient: { alpha: null, beta: null, gamma: null, ok: false },
  motionOk: false,
  motionDenied: false,
  camOn: false,
  energy: 0,
  swingT: 0,
  swingDir: 1,
  sparkT: 0,
  trail: [],
  hitFlash: 0,
  hp: C.CFG.maxHp,
  feed: [],
  netStatus: 'off',
  lastSt: 0,
  lastHud: 0,
  lastRadar: 0,
  myScore: 0,
  winTags: C.CFG.winTags,
  timerLeft: C.CFG.roundMs,
  roundOver: false,
  inCone: false,
  targetId: null,
  drag: null,
  fps: 60,
  seenFeed: new Set(),
  hostId: null,
  frameCount: 0,
  fpsAt: 0,
};

const swingDet = C.createPeakDetector({ high: 14, low: 5, minGapMs: C.CFG.swingCooldownMs });
const stepDet = C.createPeakDetector({ high: 2.2, low: 0.9, minGapMs: 260 });

/* ------------------------------------------------------------------ */
/* sound (synthesised, no asset files)                                 */
/* ------------------------------------------------------------------ */
const Sfx = {
  ctx: null,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);
    this.master = master;

    const g = ctx.createGain();
    g.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    lp.Q.value = 7;
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 84;
    const o2 = ctx.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = 86.6;
    o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(master);
    o1.start(); o2.start();
    this.hum = { g, lp, o1, o2 };

    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    this.noise = buf;
  },
  armed(on) {
    if (!this.hum) return;
    const t = this.ctx.currentTime;
    this.hum.g.gain.setTargetAtTime(on ? 0.045 : 0, t, 0.18);
  },
  humLevel(e) {
    if (!this.hum) return;
    const t = this.ctx.currentTime;
    this.hum.lp.frequency.setTargetAtTime(480 + e * 2100, t, 0.07);
    this.hum.g.gain.setTargetAtTime(0.045 + e * 0.1, t, 0.05);
  },
  swing() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.22);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.26);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = 700; f.Q.value = 1.4;
    o.connect(f); f.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.3);
  },
  clash() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.setValueAtTime(2400, t); f.Q.value = 2.5;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.3, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + 0.2);
    const o = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(880, t);
    o.frequency.exponentialRampToValueAtTime(420, t + 0.12);
    og.gain.setValueAtTime(0.12, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(og); og.connect(this.master); o.start(t); o.stop(t + 0.16);
  },
  hurt() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(80, t + 0.3);
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.34);
  },
  win() {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime;
    [523, 659, 784, 1047].forEach((f, i) => {
      const t = t0 + i * 0.12;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.15, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.4);
    });
  },
};

/* ------------------------------------------------------------------ */
/* network: MQTT over websocket, public broker, no account needed      */
/* ------------------------------------------------------------------ */
const BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const ROOT = 'saberlive/v1';

class Net {
  constructor(code, role, onMsg, onStatus) {
    this.code = code;
    this.role = role;
    this.onMsg = onMsg;
    this.onStatus = onStatus;
    this.bi = 0;
    this.closed = false;
    this.client = null;
    this.broker = '';
    this.rx = 0;
    this.tx = 0;
    this.subs = [];
  }
  topics() {
    return { in: `${ROOT}/${this.code}/in`, out: `${ROOT}/${this.code}/out` };
  }
  pub(topic, obj) {
    const c = this.client;
    if (!c || !c.connected) return false;
    try { c.publish(topic, JSON.stringify(obj), { qos: 0, retain: false }); this.tx++; return true; } catch (e) { return false; }
  }
  send(obj) { const t = this.topics(); return this.pub(t.in, obj); }
  close() {
    this.closed = true;
    if (this.client) { try { this.client.end(true); } catch (e) {} this.client = null; }
  }
  async start() {
    if (!window.mqtt) throw new Error('mqtt library missing');
    let lastErr = null;
    for (let i = 0; i < BROKERS.length; i++) {
      const url = BROKERS[this.bi % BROKERS.length];
      try {
        await this.once(url);
        this.onStatus('live', url);
        this.watch();
        return;
      } catch (e) {
        lastErr = e;
        this.bi++;
        await sleep(250);
      }
    }
    throw lastErr || new Error('no broker');
  }
  watch() {
    (async () => {
      while (!this.closed) {
        await this.waitDrop();
        if (this.closed) return;
        this.onStatus('reconnecting', this.broker);
        this.bi++;
        let back = false;
        while (!this.closed && !back) {
          try {
            await this.once(BROKERS[this.bi % BROKERS.length]);
            back = true;
            this.onStatus('live', this.broker);
          } catch (e) {
            this.bi++;
            await sleep(700);
          }
        }
      }
    })();
  }
  once(url) {
    return new Promise((resolve, reject) => {
      const t = this.topics();
      let settled = false;
      const client = window.mqtt.connect(url, {
        clientId: 'slb-' + Math.random().toString(16).slice(2, 10),
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: 9000,
        keepalive: 25,
      });
      const timer = setTimeout(() => fail(new Error('timeout')), 10000);
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { client.end(true); } catch (e) {}
        reject(err);
      };
      client.on('error', fail);
      client.on('connect', () => {
        if (settled) { try { client.end(true); } catch (e) {} return; }
        settled = true;
        clearTimeout(timer);
        client.removeListener('error', fail);
        client.on('error', () => {});
        this.client = client;
        this.broker = url;
        const sub = this.role === 'host' ? t.in : t.out;
        this.subs = [sub];
        client.subscribe([sub], { qos: 0 }, (err, granted) => {
          if (err) console.warn('subscribe failed', String(err));
          resolve();
        });
      });
      client.on('message', (topic, payload) => {
        let obj = null;
        try { obj = JSON.parse(payload.toString()); } catch (e) { return; }
        if (obj) { this.rx++; this.onMsg(obj); }
      });
    });
  }
  waitDrop() {
    return new Promise((resolve) => {
      const c = this.client;
      if (!c) return resolve();
      const done = () => { c.removeListener('close', done); c.removeListener('offline', done); resolve(); };
      c.on('close', done);
      c.on('offline', done);
    });
  }
}

/* ------------------------------------------------------------------ */
/* device: camera, motion, wake lock                                   */
/* ------------------------------------------------------------------ */
async function startCamera() {
  const v = $('#cam');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 960 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 },
      },
      audio: false,
    });
    v.srcObject = stream;
    try { await v.play(); } catch (e) {}
    S.camOn = true;
    document.body.classList.add('cam-on');
    document.body.classList.remove('cam-off');
  } catch (e) {
    S.camOn = false;
    document.body.classList.add('cam-off');
    document.body.classList.remove('cam-on');
  }
}

async function startMotion() {
  // iOS gates motion behind an explicit prompt that must run inside a tap.
  const needsPrompt = typeof window.DeviceMotionEvent !== 'undefined'
    && typeof window.DeviceMotionEvent.requestPermission === 'function'
    && /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (needsPrompt) {
    for (const Ctor of [window.DeviceMotionEvent, window.DeviceOrientationEvent]) {
      try {
        if (Ctor && typeof Ctor.requestPermission === 'function') {
          const r = await Ctor.requestPermission();
          if (r !== 'granted') S.motionDenied = true;
        }
      } catch (e) { S.motionDenied = true; }
    }
  }
  // always listen: on Android and desktop the events simply arrive, no prompt exists
  window.addEventListener('deviceorientation', onOrient, true);
  window.addEventListener('devicemotion', onMotion, true);
  setTimeout(() => {
    if (!S.motionOk) S.noMotion = true;
  }, 3000);
}

function onOrient(e) {
  if (e.alpha != null) {
    S.orient.alpha = e.alpha;
    S.orient.beta = e.beta;
    S.orient.gamma = e.gamma;
    S.orient.ok = true;
    S.facing = (360 - e.alpha) % 360;
  }
}

function onMotion(e) {
  const mag = C.motionMagnitude(e);
  if (!isFinite(mag)) return;
  const t = now();
  S.motionOk = true;
  S.energy = C.motionEnergy(e);
  Sfx.humLevel(S.energy);
  if (swingDet.push(mag, t)) doSwing();
  if (t - swingDet.lastAt > 500 && stepDet.push(mag, t)) stepForward();
}

async function keepAwake() {
  try {
    if ('wakeLock' in navigator) S.wakeLock = await navigator.wakeLock.request('screen');
  } catch (e) {}
}

/* ------------------------------------------------------------------ */
/* screens                                                             */
/* ------------------------------------------------------------------ */
const SCREENS = { start: '#scr-start', lobby: '#scr-lobby', game: '#scr-game', over: '#scr-over' };
function show(name) {
  Object.entries(SCREENS).forEach(([k, sel]) => $(sel).classList.toggle('show', k === name));
  S.phase = name;
  if (name === 'game') {
    $('#hint').classList.remove('gone');
    setTimeout(() => $('#hint').classList.add('gone'), 6000);
  }
}

function err(msg) { $('#err').textContent = msg || ''; }

/* ------------------------------------------------------------------ */
/* match helpers                                                       */
/* ------------------------------------------------------------------ */
function snapshotFromMatch(m) {
  return {
    t: 'snap',
    seq: m.seq,
    phase: m.phase,
    left: Math.max(0, m.endsAt - now()),
    winTags: m.winTags,
    winner: m.winner,
    players: m.order.filter((id) => m.players[id]).map((id) => {
      const p = m.players[id];
      return {
        i: p.id, n: p.name, x: +p.x.toFixed(2), y: +p.y.toFixed(2), a: Math.round(p.a),
        h: p.hp, s: p.score, al: p.alive ? 1 : 0, r: p.respawnAt, v: p.invulnUntil,
      };
    }),
    feed: m.feed.slice(-5),
  };
}

// Build a match-shaped view for local aiming decisions.
function currentView() {
  const snap = S.snap;
  if (!snap) return null;
  const m = { phase: snap.phase, players: {}, order: [], winTags: snap.winTags };
  for (const p of snap.players) {
    m.players[p.i] = { id: p.i, name: p.n, x: p.x, y: p.y, a: p.a, hp: p.h, alive: !!p.al, score: p.s };
    m.order.push(p.i);
  }
  const me = m.players[S.myId];
  if (me) { me.x = S.pos.x; me.y = S.pos.y; me.a = facingNow(); me.alive = true; }
  return m;
}

function facingNow() {
  return ((S.facing + S.aimOffset) % 360 + 360) % 360;
}

function mySnapPlayer() {
  if (!S.snap) return null;
  return S.snap.players.find((p) => p.i === S.myId) || null;
}

/* ------------------------------------------------------------------ */
/* solo                                                                */
/* ------------------------------------------------------------------ */
function enterSolo() {
  S.solo = true;
  S.isHost = true;
  S.room = 'SOLO';
  const m = C.createMatch({ now: now() });
  S.match = m;
  C.addPlayer(m, S.myId, S.name || 'You', now());
  const botNames = ['Droid Alpha', 'Droid Beta', 'Droid Gamma'];
  botNames.forEach((n, i) => {
    const b = C.addPlayer(m, 'bot' + i, n, now());
    b.bot = true;
    b.x = Math.cos(i * 2.1) * 4;
    b.y = Math.sin(i * 2.1) * 4;
  });
  C.startRound(m, now());
  S.pos = { x: m.players[S.myId].x, y: m.players[S.myId].y };
  S.snap = snapshotFromMatch(m);
  S.hp = C.CFG.maxHp;
  show('game');
  Sfx.armed(true);
  loopHost(100);
}

function soloBots() {
  const t = now() / 1000;
  if (!S.match) return;
  ['bot0', 'bot1', 'bot2'].forEach((id, i) => {
    const p = S.match.players[id];
    if (!p) return;
    const r = 2.6 + i * 1.4;
    const sp = 0.32 + i * 0.12;
    const ang = t * sp + i * 2.2;
    p.x = Math.cos(ang) * r;
    p.y = Math.sin(ang) * r;
    p.a = ((ang * 180) / Math.PI + 180) % 360;
    p.lastSeen = now();
  });
}

/* ------------------------------------------------------------------ */
/* host loop                                                           */
/* ------------------------------------------------------------------ */
function loopHost(period) {
  if (S.hostTimer) clearInterval(S.hostTimer);
  S.hostTimer = setInterval(() => {
    const m = S.match;
    if (!m) return;
    const t = now();
    if (S.solo) soloBots();
    if (m.players[S.myId]) C.setPos(m, S.myId, S.pos.x, S.pos.y, facingNow(), t);
    C.tick(m, t);
    if (!S.solo) {
      for (const id of m.order.slice()) {
        const p = m.players[id];
        if (p && !p.bot && id !== S.myId && t - p.lastSeen > C.CFG.dropMs) C.removePlayer(m, id);
      }
    }
    const snap = snapshotFromMatch(m);
    S.snap = snap;
    S.snapAt = t;
    if (!S.solo && S.net) S.net.pub(S.net.topics().out, snap);
    onSnapshotApplied(snap);
  }, period);
}

function hostOnMsg(msg) {
  const m = S.match;
  if (!m) return;
  const t = now();
  if (msg.t === 'hi') {
    const isNew = !m.players[msg.from];
    const p = C.addPlayer(m, msg.from, (msg.name || 'Player').slice(0, 14), t);
    p.lastSeen = t;
    S.net.pub(S.net.topics().out, { t: 'welcome', you: msg.from, host: S.myId, winTags: m.winTags, arena: m.arena });
    const snap = snapshotFromMatch(m);
    S.net.pub(S.net.topics().out, snap);
    if (isNew) pushFeed(`${p.name} joined`);
    renderLobbyPlayers();
    return;
  }
  if (msg.t === 'st') {
    if (m.players[msg.from]) C.setPos(m, msg.from, msg.x, msg.y, msg.a, t);
    return;
  }
  if (msg.t === 'sw') {
    const att = m.players[msg.from];
    if (!att) return;
    const res = msg.target ? C.tryHit(m, msg.from, msg.target, t) : { ok: false, reason: 'no-target' };
    if (res.ok) {
      S.net.pub(S.net.topics().out, { t: 'hit', by: msg.from, target: res.target, dmg: res.damage, hp: res.hp, killed: res.killed, score: res.score });
      const tp = m.players[res.target];
      pushFeed(`${att.name} hit ${tp ? tp.name : 'someone'}${res.killed ? ' - down!' : ''}`);
      Sfx.clash();
    } else if (res.reason === 'cooldown' || res.reason === 'not-playing') {
      return;
    }
    return;
  }
  if (msg.t === 'bye') {
    const p = m.players[msg.from];
    if (p) { pushFeed(`${p.name} left`); C.removePlayer(m, msg.from); renderLobbyPlayers(); }
  }
}

function hostStartRound() {
  const m = S.match;
  if (!m) return;
  C.startRound(m, now());
  const me = m.players[S.myId];
  if (me) S.pos = { x: me.x, y: me.y };
  const snap = snapshotFromMatch(m);
  S.snap = snap;
  S.snapAt = now();
  if (S.net) S.net.pub(S.net.topics().out, snap);
  S.hp = C.CFG.maxHp;
  S.roundOver = false;
  show('game');
  Sfx.armed(true);
  if (!S.solo) loopHost(100);
}

/* ------------------------------------------------------------------ */
/* client                                                              */
/* ------------------------------------------------------------------ */
function clientOnMsg(msg) {
  if (msg.t === 'welcome') {
    S.hostId = msg.host;
    S.winTags = msg.winTags || C.CFG.winTags;
    S.joined = true;
    if (S.phase === 'lobby') renderLobbyPlayers();
    return;
  }
  if (msg.t === 'snap') {
    S.prevSnap = S.snap;
    S.prevSnapAt = S.snapAt;
    S.snap = msg;
    S.snapAt = now();
    onSnapshotApplied(msg);
    return;
  }
  if (msg.t === 'hit') {
    if (msg.target === S.myId) {
      damageFeedback(msg.dmg, msg.killed);
    } else if (msg.by === S.myId) {
      hitConfirm(msg.killed);
    }
    return;
  }
}

function sendState() {
  if (S.solo || !S.net) return;
  const t = now();
  if (t - S.lastSt < 1000 / C.CFG.stateHz) return;
  S.lastSt = t;
  S.net.send({ t: 'st', from: S.myId, x: +S.pos.x.toFixed(2), y: +S.pos.y.toFixed(2), a: Math.round(facingNow()) });
}

function onSnapshotApplied(snap) {
  const me = snap.players.find((p) => p.i === S.myId);
  if (me) {
    const prev = S.hp;
    S.hp = me.h;
    S.myScore = me.s;
    if ((S.solo || S.isHost) && me.h < prev) damageFeedback(prev - me.h, !me.al);
    $('#dead').classList.toggle('show', !me.al);
    if (!me.al) {
      const left = Math.max(0, Math.ceil((me.r - now()) / 1000));
      $('#respawn').textContent = String(left);
    }
  }
  S.timerLeft = Math.max(0, (snap.left || 0) - (now() - S.snapAt));
  S.winTags = snap.winTags || C.CFG.winTags;
  if (snap.feed) applyFeed(snap.feed);

  if (S.phase === 'lobby') {
    renderLobbyPlayers();
    if (snap.phase === 'playing') {
      S.roundOver = false;
      const m = snap.players.find((p) => p.i === S.myId);
      if (m) S.pos = { x: m.x, y: m.y };
      show('game');
      Sfx.armed(true);
    }
  }
  if (S.phase === 'game' && snap.phase === 'over') showOver(snap);
  if (S.phase === 'game' && snap.phase === 'lobby') show('lobby');
}

/* ------------------------------------------------------------------ */
/* swing, step, feedback                                               */
/* ------------------------------------------------------------------ */
function doSwing() {
  const t = now();
  S.swings = (S.swings || 0) + 1;
  S.swingT = 240;
  S.swingDir = Math.random() < 0.5 ? 1 : -1;
  Sfx.swing();
  if (navigator.vibrate) navigator.vibrate(12);
  const playing = (S.solo || S.isHost) ? (S.match && S.match.phase === 'playing') : (S.snap && S.snap.phase === 'playing');
  if (!playing) return;
  const view = currentView();
  const target = view ? C.pickTarget(view, S.myId) : null;
  if (S.solo || S.isHost) {
    const m = S.match;
    if (!m) return;
    C.setPos(m, S.myId, S.pos.x, S.pos.y, facingNow(), t);
    if (target) {
      const res = C.tryHit(m, S.myId, target, t);
      if (res.ok) {
        S.sparkT = 320;
        Sfx.clash();
        if (navigator.vibrate) navigator.vibrate([10, 30, 18]);
        hitConfirm(res.killed);
        const tp = m.players[res.target];
        pushFeed(`You hit ${tp ? tp.name : 'target'}${res.killed ? ' - down!' : ''}`);
        if (!S.solo && S.net) {
          S.net.pub(S.net.topics().out, { t: 'hit', by: S.myId, target: res.target, dmg: res.damage, hp: res.hp, killed: res.killed, score: res.score });
        }
        if (m.phase === 'over') { S.snap = snapshotFromMatch(m); showOver(S.snap); }
      }
    } else {
      missFeedback();
    }
  } else if (S.net) {
    S.net.send({ t: 'sw', from: S.myId, target: target || null });
    if (target) S.sparkT = 200; else missFeedback();
  }
}

function missFeedback() {
  const t = now();
  if (t - (S.lastMiss || 0) < 1600) return;
  S.lastMiss = t;
  toast('Koi samne nahi - aim ghumao');
}

function stepForward() {
  const d = C.CFG.stepMetres;
  const a = facingNow() * Math.PI / 180;
  const half = C.CFG.arena / 2;
  S.pos.x = clamp(S.pos.x + Math.sin(a) * d, -half, half);
  S.pos.y = clamp(S.pos.y + Math.cos(a) * d, -half, half);
}

function damageFeedback(dmg, killed) {
  S.hitFlash = 1;
  Sfx.hurt();
  if (navigator.vibrate) navigator.vibrate(killed ? [40, 60, 90] : [30, 40, 30]);
  toast(killed ? 'Tu down ha!' : `-${Math.round(dmg)} hp`);
}

function hitConfirm(killed) {
  const el = $('#hitmark');
  el.textContent = killed ? 'DOWN' : 'HIT';
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
}

function pushFeed(text) {
  const m = S.match;
  const k = Math.random().toString(36).slice(2);
  if (m) m.feed.push({ k, text });
  S.seenFeed.add(k);
  addFeedLine(text);
}

function applyFeed(feed) {
  for (const f of feed) {
    if (S.seenFeed && S.seenFeed.has(f.k)) continue;
    (S.seenFeed || (S.seenFeed = new Set())).add(f.k);
    addFeedLine(f.text);
  }
}

function addFeedLine(text) {
  const box = $('#feed');
  const d = document.createElement('div');
  d.textContent = text;
  box.appendChild(d);
  while (box.children.length > 4) box.removeChild(box.firstChild);
  setTimeout(() => { if (d.parentNode) d.parentNode.removeChild(d); }, 6000);
}

let toastTimer = null;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1400);
}

/* ------------------------------------------------------------------ */
/* canvas: blade, trail, sparks, reticle                               */
/* ------------------------------------------------------------------ */
const fx = $('#fx');
const g2 = fx.getContext('2d', { alpha: true });
let vw = 0, vh = 0, dpr = 1;

function resize() {
  dpr = Math.min(1.75, window.devicePixelRatio || 1);
  vw = window.innerWidth;
  vh = window.innerHeight;
  fx.width = Math.round(vw * dpr);
  fx.height = Math.round(vh * dpr);
  fx.style.width = vw + 'px';
  fx.style.height = vh + 'px';
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 220));

function stroke(g, x0, y0, x1, y1, w, color) {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.lineWidth = w;
  g.strokeStyle = color;
  g.lineCap = 'round';
  g.stroke();
}

function bladeGeom(ts) {
  const tilt = clamp(S.orient.gamma || 0, -55, 55);
  const prog = S.swingT > 0 ? 1 - S.swingT / 240 : 1;
  const ease = Math.sin(Math.PI * clamp(prog, 0, 1));
  const base = 20 + tilt * 0.75;
  const angle = base - S.swingDir * ease * 104;
  const rad = (angle * Math.PI) / 180;
  const bx = vw * 0.7;
  const by = vh * 1.03;
  const len = Math.min(vh * 0.8, vw * 1.25);
  return {
    bx, by,
    tx: bx + Math.sin(rad) * len,
    ty: by - Math.cos(rad) * len,
    rad, ease,
  };
}

function drawScene(ts) {
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
  g2.clearRect(0, 0, vw, vh);
  const b = bladeGeom(ts);

  // trail: one glowing polyline
  if (S.trail.length > 1) {
    g2.beginPath();
    g2.moveTo(S.trail[0].x, S.trail[0].y);
    for (let i = 1; i < S.trail.length; i++) g2.lineTo(S.trail[i].x, S.trail[i].y);
    g2.strokeStyle = 'rgba(110,195,255,0.5)';
    g2.lineWidth = 18;
    g2.stroke();
    g2.strokeStyle = 'rgba(200,238,255,0.75)';
    g2.lineWidth = 7;
    g2.stroke();
  }

  const flick = 0.92 + 0.08 * Math.sin(ts * 0.028) + b.ease * 0.12;
  const layers = [
    [34, `rgba(46,120,255,${0.1 * flick})`],
    [20, `rgba(70,160,255,${0.18 * flick})`],
    [11, `rgba(140,210,255,${0.45 * flick})`],
    [5.5, `rgba(236,248,255,${0.96 * flick})`],
    [2, `rgba(255,255,255,1)`],
  ];
  for (const [w, col] of layers) stroke(g2, b.bx, b.by, b.tx, b.ty, w, col);

  // hilt
  const hx = b.bx - Math.sin(b.rad) * 10;
  const hy = b.by - Math.cos(b.rad) * 10;
  stroke(g2, hx, hy, b.bx, b.by, 16, 'rgba(24,30,44,0.95)');
  stroke(g2, hx, hy, b.bx, b.by, 8, 'rgba(120,140,170,0.9)');

  // impact spark at the tip
  if (S.sparkT > 0) {
    const k = S.sparkT / 320;
    g2.globalAlpha = k;
    const r = 26 + (1 - k) * 34;
    const grad = g2.createRadialGradient(b.tx, b.ty, 0, b.tx, b.ty, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.35, 'rgba(150,225,255,0.6)');
    grad.addColorStop(1, 'rgba(60,140,255,0)');
    g2.fillStyle = grad;
    g2.beginPath();
    g2.arc(b.tx, b.ty, r, 0, Math.PI * 2);
    g2.fill();
    g2.globalAlpha = 1;
  }

  // reticle
  const cx = vw / 2;
  const cy = vh * 0.4;
  const hot = S.inCone;
  g2.strokeStyle = hot ? 'rgba(120,255,190,0.95)' : 'rgba(210,230,255,0.4)';
  g2.lineWidth = hot ? 2.4 : 1.6;
  g2.beginPath();
  g2.arc(cx, cy, hot ? 15 : 12, 0, Math.PI * 2);
  g2.stroke();
  for (const a of [0, 90, 180, 270]) {
    const r0 = hot ? 20 : 16;
    const r1 = r0 + 7;
    const rad = (a * Math.PI) / 180;
    stroke(g2, cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0, cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1, 2, hot ? 'rgba(120,255,190,0.9)' : 'rgba(210,230,255,0.32)');
  }
  if (hot) {
    g2.fillStyle = 'rgba(120,255,190,0.9)';
    g2.beginPath();
    g2.arc(cx, cy, 2.5, 0, Math.PI * 2);
    g2.fill();
  }
}

function clearCanvas() {
  g2.setTransform(1, 0, 0, 1, 0, 0);
  g2.clearRect(0, 0, fx.width, fx.height);
}

/* ------------------------------------------------------------------ */
/* radar                                                               */
/* ------------------------------------------------------------------ */
function radarTarget() {
  if (S.phase === 'game') return $('#radar');
  if (S.phase === 'lobby') return $('#radar-lobby');
  return null;
}

function drawRadar() {
  const cv = radarTarget();
  if (!cv || !cv.offsetParent) return;
  const g = cv.getContext('2d');
  const w = cv.width, h = cv.height, cx = w / 2, cy = h / 2;
  const R = w * 0.44;
  const scale = R / (C.CFG.arena / 2);
  g.clearRect(0, 0, w, h);

  g.strokeStyle = 'rgba(120,170,255,0.2)';
  g.lineWidth = 1;
  for (const f of [0.34, 0.67, 1]) {
    g.beginPath();
    g.arc(cx, cy, R * f, 0, Math.PI * 2);
    g.stroke();
  }

  const a = (facingNow() * Math.PI) / 180 - Math.PI / 2;
  const halfArc = ((C.CFG.hitArcDeg / 2) * Math.PI) / 180;
  g.beginPath();
  g.moveTo(cx, cy);
  g.arc(cx, cy, C.CFG.hitRange * scale, a - halfArc, a + halfArc);
  g.closePath();
  g.fillStyle = 'rgba(90,190,255,0.18)';
  g.fill();

  const snap = S.snap;
  if (snap) {
    snap.players.forEach((p, i) => {
      if (p.i === S.myId) return;
      const px = cx + p.x * scale;
      const py = cy - p.y * scale;
      g.beginPath();
      g.arc(px, py, 4.5, 0, Math.PI * 2);
      g.fillStyle = p.al ? PCOLORS[i % PCOLORS.length] : 'rgba(120,130,150,0.45)';
      g.fill();
      if (!p.al) {
        g.strokeStyle = 'rgba(255,80,110,0.7)';
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(px - 4, py - 4); g.lineTo(px + 4, py + 4);
        g.moveTo(px + 4, py - 4); g.lineTo(px - 4, py + 4);
        g.stroke();
      }
      // facing tick
      const ra = (p.a * Math.PI) / 180 - Math.PI / 2;
      stroke(g, px, py, px + Math.cos(ra) * 8, py + Math.sin(ra) * 8, 1.4, 'rgba(230,240,255,0.5)');
    });
  }

  const mx = cx + S.pos.x * scale;
  const my = cy - S.pos.y * scale;
  g.beginPath();
  g.arc(mx, my, 5.5, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.strokeStyle = 'rgba(60,140,255,0.9)';
  g.lineWidth = 2;
  g.stroke();
}

function radarPoint(cv, ev) {
  const rect = cv.getBoundingClientRect();
  const w = cv.width, h = cv.height;
  const x = ((ev.clientX - rect.left) / rect.width) * w;
  const y = ((ev.clientY - rect.top) / rect.height) * h;
  const cx = w / 2, cy = h / 2;
  const R = w * 0.44;
  const scale = R / (C.CFG.arena / 2);
  let mx = (x - cx) / scale;
  let my = -(y - cy) / scale;
  const half = C.CFG.arena / 2;
  const d = Math.hypot(mx, my);
  if (d > half) { mx = (mx / d) * half; my = (my / d) * half; }
  return { x: clamp(mx, -half, half), y: clamp(my, -half, half) };
}

/* ------------------------------------------------------------------ */
/* hud                                                                 */
/* ------------------------------------------------------------------ */
function updateHud() {
  if (S.phase === 'game') {
    const pct = Math.max(0, Math.min(100, S.hp));
    const fill = $('#hpfill');
    fill.style.width = pct + '%';
    fill.classList.toggle('low', pct <= 34);
    $('#hptext').textContent = String(Math.round(pct));
    const s = Math.max(0, Math.round(S.timerLeft / 1000));
    $('#timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('#tagtext').textContent = String(S.myScore);
    $('.tags span').textContent = '/' + S.winTags;
    $('#roomlabel').textContent = S.solo ? 'SOLO' : S.room;
    const dot = $('#netdot');
    dot.className = 'dot' + (S.netStatus === 'live' ? ' live' : S.netStatus === 'reconnecting' ? ' warn' : '');
    if (S.noMotion && !S.hintSwapped) {
      S.hintSwapped = true;
      const h = $('#hint');
      h.textContent = 'Sensor nahi mila - screen pe tap karke swing karo, drag se aim';
      h.classList.remove('gone');
      setTimeout(() => h.classList.add('gone'), 8000);
    }
    const view = currentView();
    const target = view ? C.pickTarget(view, S.myId) : null;
    S.inCone = !!target;
    S.targetId = target;
    sendState();
    if (!S.solo && !S.isHost && now() - S.snapAt > 8000 && now() - (S.lastStaleToast || 0) > 12000) {
      S.lastStaleToast = now();
      toast('Host se update nahi aa raha - net check karo');
    }
  }
  const fl = $('#flash');
  if (S.hitFlash > 0) {
    fl.style.opacity = String(Math.min(1, S.hitFlash));
  } else if (fl.style.opacity !== '0') {
    fl.style.opacity = '0';
  }
}

/* ------------------------------------------------------------------ */
/* lobby + results                                                     */
/* ------------------------------------------------------------------ */
function renderLobbyPlayers() {
  const ul = $('#lobbyplayers');
  const snap = S.snap;
  $('#lobbycode').textContent = S.solo ? 'SOLO' : (S.room || '----');
  $('#lobbyme').textContent = S.name || 'You';
  if (!snap) { ul.innerHTML = ''; return; }
  ul.innerHTML = '';
  const hostId = S.isHost ? S.myId : (S.hostId || null);
  snap.players.forEach((p, i) => {
    const li = document.createElement('li');
    if (p.i === S.myId) li.classList.add('you');
    if (hostId && p.i === hostId) li.classList.add('hostname');
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = p.i === S.myId ? '#ffffff' : PCOLORS[i % PCOLORS.length];
    const nm = document.createElement('span');
    nm.textContent = p.n + (p.i === S.myId ? ' (you)' : '');
    li.appendChild(sw);
    li.appendChild(nm);
    ul.appendChild(li);
  });
  const n = snap.players.length;
  $('#lobbyhint').textContent = n < 2
    ? 'Akela hai abhi - dost ko code bhej, ya akela practice kar.'
    : `${n} log ready. Map pe apna dot drag karke apni jagah set karo.`;
  $('#btn-start').disabled = !S.isHost;
  $('#btn-start').textContent = S.isHost ? (n < 2 ? 'Start solo practice' : 'Start round') : 'Host ka wait karo...';
}

function showOver(snap) {
  if (S.roundOver) return;
  S.roundOver = true;
  Sfx.armed(false);
  const rows = snap.players.slice().sort((a, b) => b.s - a.s);
  const me = snap.players.find((p) => p.i === S.myId);
  const winner = snap.winner ? snap.players.find((p) => p.i === snap.winner) : null;
  $('#overtitle').textContent = winner ? `${winner.n} jeet gaya` : 'Draw';
  $('#oversub').textContent = me ? `Tere tags: ${me.s}` : '';
  const board = $('#board');
  board.innerHTML = '';
  rows.forEach((p, i) => {
    const li = document.createElement('li');
    if (snap.winner && p.i === snap.winner) li.classList.add('win');
    li.innerHTML = `<span class="pos">${i + 1}</span><span class="nm"></span><span class="sc">${p.s}</span>`;
    li.querySelector('.nm').textContent = p.n + (p.i === S.myId ? ' (you)' : '');
    board.appendChild(li);
  });
  if (winner && winner.i === S.myId) Sfx.win();
  show('over');
}

function leaveAll() {
  if (S.net) { try { S.net.send({ t: 'bye', from: S.myId }); } catch (e) {} S.net.close(); S.net = null; }
  if (S.hostTimer) { clearInterval(S.hostTimer); S.hostTimer = null; }
  S.match = null;
  S.snap = null;
  S.prevSnap = null;
  S.solo = false;
  S.isHost = false;
  S.room = '';
  S.netStatus = 'off';
  S.roundOver = false;
  S.seenFeed = new Set();
  $('#feed').innerHTML = '';
  Sfx.armed(false);
  show('start');
}

function onNetStatus(kind, url) {
  S.netStatus = kind;
  if (kind === 'live') {
    S.broker = url;
    if (!S.isHost && S.net) S.net.send({ t: 'hi', from: S.myId, name: S.name });
    if (S.isHost && S.net && S.match) {
      const snap = snapshotFromMatch(S.match);
      S.net.pub(S.net.topics().out, snap);
    }
  }
}

/* ------------------------------------------------------------------ */
/* start actions                                                       */
/* ------------------------------------------------------------------ */
async function bootDevice() {
  Sfx.init();
  await Promise.all([startCamera(), startMotion()]);
  keepAwake();
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch (e) {}
}

function readName() {
  const v = $('#in-name').value.trim().slice(0, 14);
  S.name = v || 'Player';
  try { localStorage.setItem('saber.name', S.name); } catch (e) {}
  return S.name;
}

async function createRoom() {
  err('');
  readName();
  await bootDevice();
  S.isHost = true;
  S.solo = false;
  S.room = roomCode();
  S.match = C.createMatch({ now: now() });
  C.addPlayer(S.match, S.myId, S.name, now());
  S.snap = snapshotFromMatch(S.match);
  S.pos = { x: 0, y: 0 };
  S.net = new Net(S.room, 'host', hostOnMsg, onNetStatus);
  show('lobby');
  renderLobbyPlayers();
  try {
    await S.net.start();
    loopHost(100);
  } catch (e) {
    err('Network se connect nahi hua. Internet check karke dobara try kar.');
  }
}

async function joinRoom(codeRaw) {
  err('');
  const code = (codeRaw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  if (code.length !== 4) { err('4 letter ka room code daal.'); return; }
  readName();
  await bootDevice();
  S.isHost = false;
  S.solo = false;
  S.room = code;
  S.match = null;
  S.snap = null;
  S.net = new Net(code, 'client', clientOnMsg, onNetStatus);
  show('lobby');
  renderLobbyPlayers();
  $('#lobbyhint').textContent = 'Room join ho raha ha...';
  try {
    await S.net.start();
    S.net.send({ t: 'hi', from: S.myId, name: S.name });
  } catch (e) {
    err('Network se connect nahi hua. Internet check karke dobara try kar.');
    return;
  }
  const deadline = now() + 5000;
  while (now() < deadline) {
    if (S.snap) break;
    await sleep(150);
  }
  if (!S.snap) {
    err('Room nahi mila. Code check kar, ya host ne room band kar diya.');
    S.net.close();
    S.net = null;
    show('start');
  }
}

/* ------------------------------------------------------------------ */
/* wiring                                                              */
/* ------------------------------------------------------------------ */
function wire() {
  $('#btn-solo').addEventListener('click', async () => {
    err('');
    readName();
    await bootDevice();
    enterSolo();
  });
  $('#btn-create').addEventListener('click', createRoom);
  $('#btn-join').addEventListener('click', () => joinRoom($('#in-code').value));
  $('#in-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom($('#in-code').value); });
  $('#btn-start').addEventListener('click', hostStartRound);
  $('#btn-again').addEventListener('click', () => {
    if (S.isHost) hostStartRound();
    else toast('Host ke start karne ka wait karo');
  });
  $('#btn-home').addEventListener('click', leaveAll);
  $('#btn-leave').addEventListener('click', leaveAll);
  $('#btn-lobby-leave').addEventListener('click', leaveAll);
  $('#btn-aim').addEventListener('click', () => { S.aimOffset = 0; toast('Aim recenter'); });

  // drag to aim; a quick tap swings when the phone has no motion sensor
  let aiming = null;
  $('#scr-game').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || e.target.id === 'radar') return;
    aiming = { x: e.clientX, y: e.clientY, off: S.aimOffset, t: now(), moved: 0 };
  });
  window.addEventListener('pointermove', (e) => {
    if (!aiming) return;
    aiming.moved = Math.max(aiming.moved, Math.abs(e.clientX - aiming.x) + Math.abs(e.clientY - aiming.y));
    S.aimOffset = aiming.off + (e.clientX - aiming.x) * 0.55;
    S.aimOffset = ((S.aimOffset + 540) % 360) - 180;
  });
  window.addEventListener('pointerup', () => {
    if (aiming && S.noMotion && aiming.moved < 14 && now() - aiming.t < 320 && S.phase === 'game') doSwing();
    aiming = null;
  });

  for (const sel of ['#radar', '#radar-lobby']) {
    const cv = $(sel);
    cv.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      S.drag = true;
      S.pos = radarPoint(cv, e);
    });
    cv.addEventListener('pointermove', (e) => {
      if (!S.drag) return;
      S.pos = radarPoint(cv, e);
    });
    const end = (e) => { S.drag = false; try { cv.releasePointerCapture(e.pointerId); } catch (err) {} };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }
}

/* ------------------------------------------------------------------ */
/* main loop                                                           */
/* ------------------------------------------------------------------ */
let lastFrame = 0;
function frame(ts) {
  const dt = lastFrame ? Math.min(80, ts - lastFrame) : 16;
  lastFrame = ts;
  S.frameCount++;
  if (ts - S.fpsAt > 600) { S.fps = Math.round((S.frameCount * 1000) / (ts - S.fpsAt)); S.frameCount = 0; S.fpsAt = ts; }

  if (S.swingT > 0) S.swingT = Math.max(0, S.swingT - dt);
  if (S.sparkT > 0) S.sparkT = Math.max(0, S.sparkT - dt);
  if (S.hitFlash > 0) S.hitFlash = Math.max(0, S.hitFlash - dt / 520);
  S.energy *= 0.94;

  if (S.phase === 'game') {
    const b = bladeGeom(ts);
    const moving = S.swingT > 0 || S.energy > 0.35;
    if (moving) {
      S.trail.push({ x: b.tx, y: b.ty, t: ts });
      if (S.trail.length > 18) S.trail.shift();
    }
    while (S.trail.length && ts - S.trail[0].t > 300) S.trail.shift();
    drawScene(ts);
  } else {
    S.trail.length = 0;
    clearCanvas();
  }

  if (ts - S.lastHud > 110) { S.lastHud = ts; updateHud(); }
  if (ts - S.lastRadar > 95) { S.lastRadar = ts; drawRadar(); }
  requestAnimationFrame(frame);
}

function boot() {
  resize();
  wire();
  try {
    const saved = localStorage.getItem('saber.name');
    if (saved) $('#in-name').value = saved;
  } catch (e) {}
  const hash = (location.hash || '').replace('#', '').toUpperCase();
  if (/^[A-Z0-9]{4}$/.test(hash)) $('#in-code').value = hash;
  document.body.classList.add('cam-off');
  requestAnimationFrame(frame);
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

boot();

// exposed for automated tests
window.SaberTest = { S, C, doSwing, enterSolo, createRoom, joinRoom, hostStartRound, facingNow, setPos: (x, y) => { S.pos = { x, y }; }, net: () => S.net };
