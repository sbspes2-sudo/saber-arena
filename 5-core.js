// core.js — pure game logic, no DOM. Used by the browser app and by node tests.

export const CFG = {
  arena: 24,            // square arena in metres, centred on 0,0
  hitRange: 3.5,        // metres a swing reaches
  hitArcDeg: 90,        // full width of the hit cone in front of the attacker
  damage: 22,
  maxHp: 100,
  respawnMs: 4000,
  invulnMs: 1600,
  swingCooldownMs: 420,
  roundMs: 180000,      // 3 minutes
  winTags: 10,          // first to this many tags wins
  stepMetres: 0.62,
  stateHz: 8,
  snapHz: 10,
  dropMs: 12000,        // host forgets a player it has not heard from
};

const D2R = Math.PI / 180;

export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

export function dist(a, b) { return Math.hypot(b.x - a.x, b.y - a.y); }

// 0 = north (+y), 90 = east (+x), clockwise
export function bearing(from, to) {
  return (Math.atan2(to.x - from.x, to.y - from.y) / D2R + 360) % 360;
}

export function angleDiff(a, b) { return ((a - b + 540) % 360) - 180; }

export function inArc(from, to, facing, arcDeg) {
  return Math.abs(angleDiff(bearing(from, to), facing)) <= arcDeg / 2;
}

export function circleSpawns(n, radius, centre) {
  const c = centre || { x: 0, y: 0 };
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2;
    out.push({ x: c.x + Math.cos(a) * radius, y: c.y + Math.sin(a) * radius });
  }
  return out;
}

export function createMatch(opts) {
  const o = opts || {};
  return {
    phase: 'lobby',       // lobby | playing | over
    now: o.now || 0,
    endsAt: 0,
    roundMs: o.roundMs || CFG.roundMs,
    winTags: o.winTags || CFG.winTags,
    arena: o.arena || CFG.arena,
    players: {},
    order: [],
    winner: null,
    seq: 0,
    feed: [],
  };
}

export function addPlayer(m, id, name, now) {
  if (m.players[id]) { m.players[id].lastSeen = now; m.players[id].connected = true; return m.players[id]; }
  const p = {
    id, name: name || 'Player', x: 0, y: 0, a: 0,
    hp: CFG.maxHp, alive: true, score: 0,
    respawnAt: 0, invulnUntil: 0, lastSwingAt: 0, lastHitAt: 0,
    connected: true, lastSeen: now || 0, bot: false,
  };
  m.players[id] = p;
  m.order.push(id);
  if (m.phase === 'playing') placePlayer(m, p, now || 0);
  return p;
}

export function removePlayer(m, id) {
  if (!m.players[id]) return;
  delete m.players[id];
  m.order = m.order.filter((x) => x !== id);
}

// Spawn as far as possible from the nearest living opponent.
export function placePlayer(m, p, now) {
  const spawns = circleSpawns(8, m.arena * 0.34);
  let best = spawns[0], bestD = -1;
  for (const s of spawns) {
    let near = Infinity;
    for (const q of m.order.map((id) => m.players[id])) {
      if (!q || q.id === p.id || !q.alive) continue;
      near = Math.min(near, Math.hypot(q.x - s.x, q.y - s.y));
    }
    if (near > bestD) { bestD = near; best = s; }
  }
  p.x = best.x; p.y = best.y;
  p.hp = CFG.maxHp;
  p.alive = true;
  p.respawnAt = 0;
  p.invulnUntil = (now || 0) + CFG.invulnMs;
  return p;
}

export function startRound(m, now) {
  m.phase = 'playing';
  m.now = now;
  m.endsAt = now + m.roundMs;
  m.winner = null;
  m.feed = [];
  const ids = m.order.filter((id) => m.players[id]);
  const spawns = circleSpawns(ids.length, m.arena * 0.34);
  ids.forEach((id, i) => {
    const p = m.players[id];
    p.x = spawns[i].x; p.y = spawns[i].y;
    p.hp = CFG.maxHp; p.alive = true; p.score = 0;
    p.respawnAt = 0; p.invulnUntil = now + CFG.invulnMs;
    p.lastSwingAt = 0; p.lastHitAt = 0;
  });
  m.seq++;
}

export function setPos(m, id, x, y, a, now) {
  const p = m.players[id];
  if (!p) return;
  const half = m.arena / 2;
  p.x = clamp(x, -half, half);
  p.y = clamp(y, -half, half);
  if (typeof a === 'number' && isFinite(a)) p.a = ((a % 360) + 360) % 360;
  p.lastSeen = now || m.now;
}

export function canHit(m, attackerId, targetId, now) {
  const A = m.players[attackerId];
  const T = m.players[targetId];
  if (!A || !T) return { ok: false, reason: 'missing' };
  if (m.phase !== 'playing') return { ok: false, reason: 'not-playing' };
  if (!A.alive) return { ok: false, reason: 'attacker-dead' };
  if (!T.alive) return { ok: false, reason: 'target-dead' };
  if (now < T.invulnUntil) return { ok: false, reason: 'invuln' };
  if (now - A.lastSwingAt < CFG.swingCooldownMs) return { ok: false, reason: 'cooldown' };
  const d = dist(A, T);
  if (d > CFG.hitRange) return { ok: false, reason: 'range', d };
  const off = Math.abs(angleDiff(bearing(A, T), A.a));
  if (off > CFG.hitArcDeg / 2) return { ok: false, reason: 'arc', off };
  return { ok: true, d, off };
}

export function tryHit(m, attackerId, targetId, now) {
  const chk = canHit(m, attackerId, targetId, now);
  if (!chk.ok) return chk;
  const A = m.players[attackerId];
  const T = m.players[targetId];
  A.lastSwingAt = now;
  A.score += 1;
  T.hp = Math.max(0, T.hp - CFG.damage);
  T.lastHitAt = now;
  const killed = T.hp === 0;
  if (killed) {
    T.alive = false;
    T.respawnAt = now + CFG.respawnMs;
  }
  if (A.score >= m.winTags) {
    m.phase = 'over';
    m.winner = A.id;
  }
  m.seq++;
  return { ok: true, damage: CFG.damage, killed, hp: T.hp, target: T.id, score: A.score, winner: m.winner };
}

// Best target in front of the attacker, or null.
export function pickTarget(m, attackerId) {
  const A = m.players[attackerId];
  if (!A || m.phase !== 'playing' || !A.alive) return null;
  let best = null, bestScore = -Infinity;
  for (const id of m.order) {
    const T = m.players[id];
    if (!T || id === attackerId || !T.alive) continue;
    const d = dist(A, T);
    if (d > CFG.hitRange) continue;
    const off = Math.abs(angleDiff(bearing(A, T), A.a));
    if (off > CFG.hitArcDeg / 2) continue;
    const s = (CFG.hitRange - d) * 2 + (CFG.hitArcDeg / 2 - off) / 30;
    if (s > bestScore) { bestScore = s; best = T.id; }
  }
  return best;
}

export function tick(m, now) {
  m.now = now;
  if (m.phase === 'playing') {
    for (const id of m.order) {
      const p = m.players[id];
      if (!p) continue;
      if (!p.alive && p.respawnAt && now >= p.respawnAt) {
        placePlayer(m, p, now);
        m.seq++;
      }
    }
    if (now >= m.endsAt) {
      m.phase = 'over';
      let best = null, bestScore = -1, tie = false;
      for (const id of m.order) {
        const p = m.players[id];
        if (!p) continue;
        if (p.score > bestScore) { bestScore = p.score; best = id; tie = false; }
        else if (p.score === bestScore) tie = true;
      }
      m.winner = bestScore > 0 && !tie ? best : null;
      m.seq++;
    }
  }
  return m;
}

export function scoreboard(m) {
  return m.order
    .map((id) => m.players[id])
    .filter(Boolean)
    .map((p) => ({ id: p.id, name: p.name, score: p.score, hp: p.hp, alive: p.alive }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// Peak detector: fires when the signal goes above `high` after being below `low`.
export function createPeakDetector(opts) {
  const o = opts || {};
  const high = o.high != null ? o.high : 14;
  const low = o.low != null ? o.low : 5;
  const minGapMs = o.minGapMs != null ? o.minGapMs : 420;
  let armed = true;
  let last = -Infinity;
  return {
    push(mag, now) {
      if (!isFinite(mag)) return false;
      if (now - last < minGapMs) {
        if (mag < low) armed = true;
        return false;
      }
      if (armed && mag >= high) { armed = false; last = now; return true; }
      if (mag < low) armed = true;
      return false;
    },
    get lastAt() { return last; },
    reset() { armed = true; last = -Infinity; },
  };
}

// Linear acceleration magnitude (gravity removed) from a devicemotion event.
export function motionMagnitude(e) {
  const a = e && e.acceleration;
  if (a && a.x != null && a.y != null && a.z != null) {
    return Math.hypot(a.x, a.y, a.z);
  }
  const g = e && e.accelerationIncludingGravity;
  if (g && g.x != null && g.y != null && g.z != null) {
    return Math.abs(Math.hypot(g.x, g.y, g.z) - 9.81);
  }
  return NaN;
}

// Swing energy used for the hum pitch and trail strength.
export function motionEnergy(e) {
  const m = motionMagnitude(e);
  return isFinite(m) ? clamp(m / 30, 0, 1) : 0;
}
