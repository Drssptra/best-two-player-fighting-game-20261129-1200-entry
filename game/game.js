'use strict';
/* Ember vs Frost — Neon Clash. An original two-player fighting game, written for
   make.fun. Canvas only, no assets, no network. Two fighters on one rooftop stage:
   walk, jump, block, punch, kick and a meter-powered projectile. Best of 3 rounds,
   60-second timer, hit-stop, sparks, screen shake and synthesized sound.
   URL modes: ?shot=cover|play|end renders one deterministic frame for screenshots;
   ?autoplay=1 lets the AI play both fighters. */

const W = 960, H = 540, GROUND = 462, FPS = 60;
const ROUND_TIME = 60 * FPS, WIN_ROUNDS = 2;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

/* ---- deterministic randomness: seeded in shot mode, Math.random live ---- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rng = Math.random;
const rand = (a, b) => a + rng() * (b - a);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

/* ---- moves ---- */
const MOVES = {
  punch:   { startup: 5,  active: 4, recover: 9,  range: 66, dmg: 6,  kb: 3.0, hs: 4, meter: 8,  cost: 0 },
  kick:    { startup: 9,  active: 5, recover: 15, range: 96, dmg: 10, kb: 6.0, hs: 6, meter: 12, cost: 0 },
  special: { startup: 14, active: 2, recover: 20, range: 0,  dmg: 12, kb: 8.0, hs: 6, meter: 0,  cost: 50 },
};
const WALK_SPEED = 3.4, JUMP_V = -15.5, GRAVITY = 0.9;

/* ---- sound: tiny WebAudio synth, silent until first gesture ---- */
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = false; } }
  return AC || null;
}
function tone(freq, dur, type, vol, slide) {
  const ac = audio(); if (!ac) return;
  try {
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, ac.currentTime);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), ac.currentTime + dur);
    g.gain.setValueAtTime(vol, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + dur);
  } catch (e) { /* headless or muted */ }
}
function noiseBurst(dur, vol, freq) {
  const ac = audio(); if (!ac) return;
  try {
    const len = Math.floor(ac.sampleRate * dur);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const s = ac.createBufferSource(); s.buffer = buf;
    const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
    const g = ac.createGain(); g.gain.value = vol;
    s.connect(f); f.connect(g); g.connect(ac.destination); s.start();
  } catch (e) { /* ignore */ }
}
const sfx = {
  punch() { noiseBurst(0.09, 0.5, 900); tone(160, 0.08, 'sine', 0.4, 70); },
  kick() { noiseBurst(0.12, 0.6, 600); tone(110, 0.12, 'sine', 0.5, 50); },
  special() { tone(700, 0.25, 'sawtooth', 0.25, 180); noiseBurst(0.2, 0.25, 2400); },
  block() { tone(320, 0.06, 'square', 0.18, 240); },
  jump() { tone(300, 0.12, 'sine', 0.12, 520); },
  ko() { tone(220, 0.7, 'sawtooth', 0.35, 40); noiseBurst(0.5, 0.5, 500); },
  round() { tone(440, 0.12, 'square', 0.2); setTimeout(() => tone(660, 0.18, 'square', 0.2), 130); },
};

/* ---- fighters ---- */
const FIGHTERS = [
  { name: 'EMBER', color: '#ff5a2a', dark: '#a8230f', accent: '#ffc233', glow: '#ff7a3c', style: 'flame' },
  { name: 'FROST', color: '#37b6ff', dark: '#0f5fa8', accent: '#b8f1ff', glow: '#6fd6ff', style: 'ice' },
];
function makeFighter(cfg, x, facing) {
  return {
    name: cfg.name, color: cfg.color, dark: cfg.dark, accent: cfg.accent, glow: cfg.glow, style: cfg.style,
    x, y: GROUND, vx: 0, vy: 0, facing, hp: 100, meter: 0, wins: 0,
    state: 'idle', t: 0, atk: null, hasHit: false, onGround: true,
    flash: 0, animT: Math.floor(rand(0, 40)), aiPlan: null, aiT: 0,
  };
}
function resetFighter(f, x, facing) {
  f.x = x; f.y = GROUND; f.vx = 0; f.vy = 0; f.facing = facing;
  f.hp = 100; f.meter = 0; f.state = 'idle'; f.t = 0; f.atk = null; f.hasHit = false;
  f.onGround = true; f.flash = 0; f.aiPlan = null; f.aiT = 0;
}

/* ---- game state (plain data, so shot mode can snapshot it) ---- */
function newState() {
  return {
    phase: 'title', phaseT: 0, round: 1, timer: ROUND_TIME,
    f1: makeFighter(FIGHTERS[0], 300, 1),
    f2: makeFighter(FIGHTERS[1], 660, -1),
    projectiles: [], particles: [], dmgNums: [],
    hitstop: 0, shake: 0, frame: 0, winner: null, roundWinner: null,
    banner: '', bannerSub: '',
  };
}
let S = newState();

/* ---- input ---- */
const keys = {};
const P1_KEYS = { left: 'KeyA', right: 'KeyD', jump: 'KeyW', block: 'KeyS', punch: 'KeyF', kick: 'KeyG', special: 'KeyH' };
const P2_KEYS = { left: 'ArrowLeft', right: 'ArrowRight', jump: 'ArrowUp', block: 'ArrowDown', punch: 'Comma', kick: 'Period', special: 'Slash' };
const AUTO = new URLSearchParams(location.search).has('autoplay');
window.addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
  audio();
  if (e.repeat) return;
  keys[e.code] = true;
  if (S.phase === 'title' && (e.code === 'Enter' || e.code === 'Space')) startMatch();
  if (S.phase === 'matchEnd' && (e.code === 'KeyR' || e.code === 'Enter')) startMatch();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

/* on-screen buttons: P1 attack buttons bottom-left, P2 bottom-right, rematch centre */
function buttonRects() {
  const r = [];
  const defs = [
    { id: 'p1punch', x: 24, y: 496, w: 62, h: 34, label: 'PUNCH', p: 1, move: 'punch' },
    { id: 'p1kick', x: 92, y: 496, w: 62, h: 34, label: 'KICK', p: 1, move: 'kick' },
    { id: 'p1special', x: 160, y: 496, w: 62, h: 34, label: 'SPECIAL', p: 1, move: 'special' },
    { id: 'p2punch', x: 676, y: 496, w: 62, h: 34, label: 'PUNCH', p: 2, move: 'punch' },
    { id: 'p2kick', x: 744, y: 496, w: 62, h: 34, label: 'KICK', p: 2, move: 'kick' },
    { id: 'p2special', x: 812, y: 496, w: 62, h: 34, label: 'SPECIAL', p: 2, move: 'special' },
  ];
  for (const d of defs) r.push(d);
  if (S.phase === 'matchEnd') r.push({ id: 'rematch', x: 400, y: 330, w: 160, h: 46, label: 'REMATCH', p: 0, move: null });
  return r;
}
canvas.addEventListener('pointerdown', (e) => {
  audio();
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (W / rect.width);
  const y = (e.clientY - rect.top) * (H / rect.height);
  if (S.phase === 'title') { startMatch(); return; }
  if (S.phase === 'matchEnd') {
    const b = buttonRects().find((r) => r.id === 'rematch');
    if (b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) startMatch();
    return;
  }
  for (const b of buttonRects()) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      const f = b.p === 1 ? S.f1 : S.f2;
      tryAttack(f, b.move);
      return;
    }
  }
});

/* ---- AI pilot (drives autoplay and the screenshot scenes) ---- */
function aiInput(f, foe, skill) {
  // skill: { react, blockCh, aggro } — higher react = slower
  if (f.aiT > 0 && f.aiPlan) { f.aiT--; return f.aiPlan; }
  const dist = Math.abs(foe.x - f.x);
  const dir = foe.x > f.x ? 1 : -1;
  const plan = { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false };
  const r = rng();
  if (foe.state === 'attack' && foe.atk && dist < 130 && r < skill.blockCh) {
    plan.block = true;
  } else if (dist > 110) {
    if (dir > 0) plan.right = true; else plan.left = true;
    if (r < 0.03) plan.jump = true;
  } else if (dist > 60) {
    if (dir > 0) plan.right = true; else plan.left = true;
    if (r < skill.aggro * 0.5) plan.punch = true;
  } else {
    if (r < 0.30) plan.punch = true;
    else if (r < 0.55) plan.kick = true;
    else if (r < 0.70 && f.meter >= 50) plan.special = true;
    else if (r < 0.78) plan.block = true;
    else if (r < 0.84) plan.jump = true;
  }
  f.aiPlan = plan; f.aiT = skill.react;
  return plan;
}
const AI_MED = { react: 7, blockCh: 0.35, aggro: 0.8 };
const AI_WEAK = { react: 18, blockCh: 0.08, aggro: 0.35 };
const AI_STRONG = { react: 5, blockCh: 0.5, aggro: 1.0 };

function readInput(f, foe, keymap) {
  if (AUTO || S.autoAI) return aiInput(f, foe, f === S.f1 ? AI_MED : AI_MED);
  if (f.aiSkill) return aiInput(f, foe, f.aiSkill);
  return {
    left: !!keys[keymap.left], right: !!keys[keymap.right],
    jump: !!keys[keymap.jump], block: !!keys[keymap.block],
    punch: !!keys[keymap.punch], kick: !!keys[keymap.kick], special: !!keys[keymap.special],
  };
}

/* ---- combat ---- */
function tryAttack(f, kind) {
  if (f.state !== 'idle' && f.state !== 'walk') return false;
  const m = MOVES[kind];
  if (kind === 'special' && f.meter < m.cost) return false;
  if (kind === 'special') f.meter -= m.cost;
  f.state = 'attack'; f.atk = kind; f.t = 0; f.hasHit = false; f.vx = 0;
  if (kind === 'special') sfx.special();
  return true;
}
function startAttack(f, kind) { return tryAttack(f, kind); }

function bodyBox(f) { return { x: f.x - 26, y: f.y - 118, w: 52, h: 118 }; }
function attackBox(f) {
  const m = MOVES[f.atk];
  const reach = m.range;
  const x0 = f.facing > 0 ? f.x + 10 : f.x - 10 - reach;
  return { x: x0, y: f.y - 96, w: reach, h: 56 };
}
function overlap(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }

function spawnSparks(x, y, color, n, big) {
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, sp = rand(2, big ? 9 : 6);
    S.particles.push({ kind: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 1, life: rand(14, 28), max: 28, color, size: rand(3.5, big ? 8 : 6) });
  }
  // bright impact flash so a landed hit reads at a glance
  S.particles.push({ kind: 'flash', x, y, vx: 0, vy: 0, life: 10, max: 10, color, size: big ? 40 : 30 });
}
function spawnDust(x, y, n) {
  for (let i = 0; i < n; i++) S.particles.push({ kind: 'dust', x: x + rand(-14, 14), y: y - rand(0, 4), vx: rand(-1.5, 1.5), vy: rand(-1.2, -0.2), life: rand(12, 24), max: 24, color: '#9a8fa8', size: rand(2, 4.5) });
}
function addDmgNum(x, y, txt, color) { S.dmgNums.push({ x, y, txt, color, life: 45 }); }

function applyHit(att, def) {
  const m = MOVES[att.atk];
  const facingAtt = att.facing > 0 ? def.x > att.x : def.x < att.x;
  const blocking = def.state === 'block' && facingAtt;
  let dmg = m.dmg;
  if (blocking) dmg = 1;
  def.hp = Math.max(0, def.hp - dmg);
  att.meter = Math.min(100, att.meter + m.meter);
  def.meter = Math.min(100, def.meter + (blocking ? 2 : 5));
  const hx = def.x - def.facing * 20, hy = def.y - 78;
  if (blocking) {
    spawnSparks(hx, hy, '#bcd6ff', 6, false);
    sfx.block();
    def.vx = att.facing * 1.2;
  } else {
    spawnSparks(hx, hy, att.accent, 14, att.atk === 'kick');
    addDmgNum(def.x, def.y - 132, String(dmg), att.atk === 'kick' ? '#ffd23e' : '#ffffff');
    S.hitstop = m.hs;
    S.shake = att.atk === 'kick' ? 7 : 4;
    if (att.atk === 'punch') sfx.punch(); else sfx.kick();
    def.state = 'hit'; def.t = 0; def.vx = att.facing * m.kb;
    if (def.hp <= 0) { def.state = 'ko'; def.t = 0; sfx.ko(); }
  }
}

function updateFighter(f, foe, input) {
  f.animT++;
  if (f.flash > 0) f.flash--;
  f.facing = foe.x >= f.x ? 1 : -1;
  if (f.state === 'ko') { f.t++; f.vx *= 0.9; f.x += f.vx; return; }
  if (f.state === 'hit') {
    f.t++; f.x += f.vx; f.vx *= 0.86;
    if (f.t > 14) { f.state = 'idle'; f.t = 0; }
    return;
  }
  if (f.state === 'attack') {
    const m = MOVES[f.atk];
    f.t++;
    const inActive = f.t > m.startup && f.t <= m.startup + m.active;
    if (inActive && !f.hasHit && f.atk !== 'special') {
      if (overlap(attackBox(f), bodyBox(foe))) { f.hasHit = true; applyHit(f, foe); }
    }
    if (f.atk === 'special' && f.t === m.startup + 1 && !f.hasHit) {
      f.hasHit = true;
      S.projectiles.push({ x: f.x + f.facing * 34, y: f.y - 82, vx: f.facing * 7.5, owner: f, kind: f.style, dmg: m.dmg, life: 120 });
    }
    if (f.t >= m.startup + m.active + m.recover) { f.state = 'idle'; f.t = 0; f.atk = null; }
    return;
  }
  // idle / walk / block / jump
  const wantBlock = input.block && f.onGround;
  if (!f.onGround) { f.state = 'jump'; }
  else f.state = wantBlock ? 'block' : (input.left || input.right ? 'walk' : 'idle');
  if (wantBlock) { f.vx = 0; }
  else {
    let mv = 0;
    if (input.left) mv -= 1;
    if (input.right) mv += 1;
    f.vx = mv * WALK_SPEED;
    if (mv !== 0) f.walkPhase = (f.walkPhase || 0) + 0.35;
  }
  if (input.jump && f.onGround) { f.vy = JUMP_V; f.onGround = false; f.state = 'jump'; sfx.jump(); spawnDust(f.x, f.y, 4); }
  if (input.punch) startAttack(f, 'punch');
  else if (input.kick) startAttack(f, 'kick');
  else if (input.special) startAttack(f, 'special');
}

function updatePhysics(f) {
  f.vy += GRAVITY;
  f.y += f.vy;
  if (f.y >= GROUND) {
    if (!f.onGround && f.vy > 6) spawnDust(f.x, GROUND, 5);
    f.y = GROUND; f.vy = 0; f.onGround = true;
    if (f.state === 'jump') f.state = 'idle';
  }
  f.x += f.vx;
  if (f.x < 70) f.x = 70;
  if (f.x > 890) f.x = 890;
}
function separate(f1, f2) {
  const dx = f2.x - f1.x, min = 80;
  if (Math.abs(dx) < min && f1.onGround && f2.onGround) {
    const push = (min - Math.abs(dx)) / 2 * (dx >= 0 ? 1 : -1);
    f1.x = Math.max(70, f1.x - push);
    f2.x = Math.min(890, f2.x + push);
  }
}

function updateProjectiles() {
  for (const p of S.projectiles) {
    p.x += p.vx; p.life--;
    const foe = p.owner === S.f1 ? S.f2 : S.f1;
    if (foe.state !== 'ko' && overlap({ x: p.x - 14, y: p.y - 14, w: 28, h: 28 }, bodyBox(foe))) {
      p.life = 0;
      const m = MOVES.special;
      const blocking = foe.state === 'block';
      foe.hp = Math.max(0, foe.hp - (blocking ? 1 : m.dmg));
      p.owner.meter = Math.min(100, p.owner.meter + 10);
      spawnSparks(p.x, p.y, p.owner.accent, 16, true);
      addDmgNum(foe.x, foe.y - 132, String(blocking ? 1 : m.dmg), '#ffffff');
      if (!blocking) { S.hitstop = 6; S.shake = 6; foe.state = 'hit'; foe.t = 0; foe.vx = Math.sign(p.vx) * 7; sfx.kick(); }
      else sfx.block();
      if (foe.hp <= 0) { foe.state = 'ko'; foe.t = 0; sfx.ko(); }
    }
    if (rng() < 0.6) S.particles.push({ kind: 'spark', x: p.x + rand(-8, 8), y: p.y + rand(-8, 8), vx: rand(-0.5, 0.5), vy: rand(-0.5, 0.5), life: 10, max: 10, color: p.owner.accent, size: rand(1.5, 3) });
  }
  S.projectiles = S.projectiles.filter((p) => p.life > 0 && p.x > -40 && p.x < W + 40);
}
function updateParticles() {
  for (const pt of S.particles) {
    pt.x += pt.vx; pt.y += pt.vy;
    if (pt.kind === 'spark') pt.vy += 0.25;
    else pt.vy -= 0.02;
    pt.life--;
  }
  S.particles = S.particles.filter((p) => p.life > 0);
  for (const d of S.dmgNums) { d.y -= 1.4; d.life--; }
  S.dmgNums = S.dmgNums.filter((d) => d.life > 0);
}

/* ---- flow ---- */
function startMatch() {
  S.f1.wins = 0; S.f2.wins = 0; S.round = 1;
  startRound();
}
function startRound() {
  resetFighter(S.f1, 300, 1);
  resetFighter(S.f2, 660, -1);
  S.projectiles = []; S.particles = []; S.dmgNums = [];
  S.timer = ROUND_TIME; S.hitstop = 0; S.shake = 0;
  S.phase = 'intro'; S.phaseT = 0; S.roundWinner = null; S.winner = null;
  S.banner = 'ROUND ' + S.round; S.bannerSub = '';
  sfx.round();
}
function endRound(winner) {
  S.roundWinner = winner;
  winner.wins++;
  S.phase = 'roundEnd'; S.phaseT = 0;
  S.banner = 'K.O.!'; S.bannerSub = winner.name + ' TAKES ROUND ' + S.round;
  if (winner.wins >= WIN_ROUNDS) { S.winner = winner; }
}
function step() {
  S.frame++;
  if (S.shake > 0) S.shake *= 0.88;
  if (S.phase === 'title' || S.phase === 'matchEnd') { updateParticles(); return; }
  if (S.phase === 'intro') {
    S.phaseT++;
    if (S.phaseT === 55) { S.banner = 'FIGHT!'; sfx.round(); }
    if (S.phaseT > 85) { S.phase = 'fight'; S.phaseT = 0; S.banner = ''; }
    return;
  }
  if (S.phase === 'roundEnd') {
    S.phaseT++;
    updateParticles();
    updateFighter(S.f1, S.f2, { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false });
    updateFighter(S.f2, S.f1, { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false });
    updatePhysics(S.f1); updatePhysics(S.f2);
    if (S.phaseT > 150) {
      if (S.winner) { S.phase = 'matchEnd'; S.phaseT = 0; S.banner = S.winner.name + ' WINS!'; S.bannerSub = 'First to ' + WIN_ROUNDS + ' rounds — press R or tap REMATCH to fight again'; }
      else { S.round++; startRound(); }
    }
    return;
  }
  // fight
  if (S.hitstop > 0) { S.hitstop--; updateParticles(); return; }
  S.timer--;
  const i1 = readInput(S.f1, S.f2, P1_KEYS);
  const i2 = readInput(S.f2, S.f1, P2_KEYS);
  updateFighter(S.f1, S.f2, i1);
  updateFighter(S.f2, S.f1, i2);
  updatePhysics(S.f1); updatePhysics(S.f2);
  separate(S.f1, S.f2);
  updateProjectiles();
  updateParticles();
  if (S.f1.hp <= 0 && S.f1.state === 'ko') endRound(S.f2);
  else if (S.f2.hp <= 0 && S.f2.state === 'ko') endRound(S.f1);
  else if (S.timer <= 0) {
    if (S.f1.hp === S.f2.hp) { S.phase = 'roundEnd'; S.phaseT = 0; S.banner = 'DRAW!'; S.bannerSub = 'Round ' + S.round + ' ends even — replaying'; S.roundWinner = null; }
    else endRound(S.f1.hp > S.f2.hp ? S.f1 : S.f2);
  }
}

/* ---- rendering ---- */
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawBackground() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1b1040'); g.addColorStop(0.45, '#57244f'); g.addColorStop(0.72, '#c2433b'); g.addColorStop(1, '#241028');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // low sun
  const sg = ctx.createRadialGradient(480, 330, 8, 480, 330, 150);
  sg.addColorStop(0, 'rgba(255,214,120,0.95)'); sg.addColorStop(0.35, 'rgba(255,150,80,0.55)'); sg.addColorStop(1, 'rgba(255,120,60,0)');
  ctx.fillStyle = sg; ctx.fillRect(280, 130, 400, 400);
  ctx.fillStyle = '#ffd678';
  ctx.beginPath(); ctx.arc(480, 330, 42, 0, Math.PI * 2); ctx.fill();
  // far skyline
  ctx.fillStyle = '#2c1745';
  const far = [[0, 300, 70, 162], [80, 260, 60, 202], [150, 310, 90, 152], [250, 270, 55, 192], [640, 280, 70, 182], [720, 250, 60, 212], [790, 300, 80, 162], [880, 270, 80, 192]];
  for (const b of far) ctx.fillRect(b[0], b[1], b[2], b[3]);
  // near skyline with lit windows
  ctx.fillStyle = '#1a0e2e';
  const near = [[0, 350, 110, 112], [120, 320, 90, 142], [220, 360, 80, 102], [700, 330, 90, 132], [800, 360, 80, 102], [890, 340, 70, 122]];
  for (const b of near) ctx.fillRect(b[0], b[1], b[2], b[3]);
  ctx.fillStyle = '#ffd678';
  for (let i = 0; i < 26; i++) {
    const bx = [0, 120, 220, 700, 800, 890][i % 6];
    const bw = [110, 90, 80, 90, 80, 70][i % 6];
    const wx = bx + 12 + ((i * 37) % Math.max(20, bw - 24));
    const wy = 330 + ((i * 53) % 110);
    if (((i * 2654435761) % 100) / 100 < 0.85) ctx.fillRect(wx, wy, 7, 9);
  }
  // neon sign, low in the sky so it never fights the HUD (hidden on the title screen)
  if (S.phase !== 'title') {
    ctx.save();
    ctx.shadowColor = '#ff2e88'; ctx.shadowBlur = 18;
    ctx.fillStyle = '#ff5da2';
    ctx.font = 'bold 26px Verdana, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('NEON CLASH', 480, 158);
    ctx.restore();
  }
  // rooftop floor
  const fg = ctx.createLinearGradient(0, GROUND, 0, H);
  fg.addColorStop(0, '#3a2b52'); fg.addColorStop(0.25, '#241a38'); fg.addColorStop(1, '#120a20');
  ctx.fillStyle = fg; ctx.fillRect(0, GROUND, W, H - GROUND);
  ctx.fillStyle = 'rgba(255,120,80,0.18)';
  ctx.fillRect(0, GROUND, W, 3);
  ctx.strokeStyle = 'rgba(140,120,180,0.35)'; ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    ctx.beginPath(); ctx.moveTo(0, GROUND + i * 16); ctx.lineTo(W, GROUND + i * 16); ctx.stroke();
  }
  // floor reflections of the fighters' glows
  for (const f of [S.f1, S.f2]) {
    const rg = ctx.createRadialGradient(f.x, GROUND + 8, 2, f.x, GROUND + 8, 60);
    rg.addColorStop(0, f.glow + '55'); rg.addColorStop(1, f.glow + '00');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.ellipse(f.x, GROUND + 10, 58, 10, 0, 0, Math.PI * 2); ctx.fill();
  }
}

function drawFighter(f) {
  const shx = S.shake > 0.5 ? rand(-S.shake, S.shake) : 0;
  const shy = S.shake > 0.5 ? rand(-S.shake, S.shake) * 0.6 : 0;
  ctx.save();
  ctx.translate(f.x + shx, f.y + shy);
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath(); ctx.ellipse(0, 4, 34, 7, 0, 0, Math.PI * 2); ctx.fill();
  if (f.state === 'ko') {
    ctx.rotate(f.facing * 0.06);
    ctx.fillStyle = f.dark;
    rr(-58, -22, 116, 22, 10); ctx.fill();
    ctx.fillStyle = f.color;
    ctx.beginPath(); ctx.arc(-52, -14, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-58, -18); ctx.lineTo(-46, -10); ctx.moveTo(-46, -18); ctx.lineTo(-58, -10); ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.scale(f.facing, 1);
  ctx.scale(1.12, 1.12);
  const bob = f.state === 'idle' ? Math.sin(f.animT * 0.09) * 2.5 : 0;
  const lean = f.state === 'hit' ? -0.22 : f.state === 'block' ? 0.08 : (f.state === 'walk' ? 0.12 : 0.04);
  ctx.translate(0, -bob);
  ctx.rotate(lean);
  const m = f.atk ? MOVES[f.atk] : null;
  const atkP = m && f.state === 'attack'
    ? Math.min(1, Math.max(0, (f.t - m.startup) / Math.max(1, m.active))) : 0;
  const ext = m && f.state === 'attack' && f.t > m.startup ? 14 + atkP * (f.atk === 'kick' ? 46 : 34) : 0;
  const flash = f.flash > 0 || f.state === 'hit';
  // back leg
  ctx.strokeStyle = f.dark; ctx.lineWidth = 11; ctx.lineCap = 'round';
  const wp = f.state === 'walk' ? Math.sin(f.walkPhase || 0) * 12 : 0;
  ctx.beginPath(); ctx.moveTo(-4, -58); ctx.lineTo(-12 - wp, 0); ctx.stroke();
  // front leg (kick extends it)
  ctx.strokeStyle = f.color;
  ctx.beginPath(); ctx.moveTo(4, -58);
  if (f.atk === 'kick' && f.state === 'attack' && f.t > m.startup) ctx.lineTo(10 + ext, -52 - atkP * 6);
  else ctx.lineTo(12 + wp, 0);
  ctx.stroke();
  // torso
  ctx.fillStyle = flash ? '#ffffff' : f.color;
  const wide = f.style === 'flame' ? 40 : 32;
  rr(-wide / 2, -112, wide, 58, 12); ctx.fill();
  ctx.fillStyle = f.dark;
  ctx.fillRect(-wide / 2, -66, wide, 8);
  // belt / sash
  ctx.fillStyle = f.accent;
  ctx.fillRect(-wide / 2, -72, wide, 5);
  // back arm
  ctx.strokeStyle = f.dark; ctx.lineWidth = 9;
  ctx.beginPath(); ctx.moveTo(-6, -100); ctx.lineTo(-22, -66); ctx.stroke();
  // head
  ctx.fillStyle = flash ? '#ffffff' : '#f2c89b';
  ctx.beginPath(); ctx.arc(6, -126, 15, 0, Math.PI * 2); ctx.fill();
  // hair / crest
  ctx.fillStyle = f.style === 'flame' ? '#ff8a1e' : '#7fd8ff';
  if (f.style === 'flame') {
    ctx.beginPath();
    ctx.moveTo(-8, -132); ctx.lineTo(-2, -152); ctx.lineTo(4, -138); ctx.lineTo(12, -156);
    ctx.lineTo(16, -136); ctx.lineTo(24, -144); ctx.lineTo(20, -124); ctx.closePath(); ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(-8, -134); ctx.lineTo(22, -146); ctx.lineTo(24, -134); ctx.lineTo(10, -128); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#dff6ff';
    ctx.beginPath(); ctx.moveTo(24, -142); ctx.lineTo(34, -132); ctx.lineTo(22, -130); ctx.closePath(); ctx.fill();
  }
  // eye
  ctx.fillStyle = '#1a1a2e';
  ctx.beginPath(); ctx.arc(12, -128, 2.6, 0, Math.PI * 2); ctx.fill();
  // front arm: punch extends, block crosses
  ctx.strokeStyle = flash ? '#ffffff' : f.color; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(8, -100);
  if (f.atk === 'punch' && f.state === 'attack' && f.t > m.startup) ctx.lineTo(12 + ext, -96);
  else if (f.state === 'block') ctx.lineTo(26, -78);
  else ctx.lineTo(24, -70);
  ctx.stroke();
  // fist / glove
  ctx.fillStyle = f.accent;
  ctx.beginPath();
  if (f.atk === 'punch' && f.state === 'attack' && f.t > m.startup) ctx.arc(14 + ext, -96, 9, 0, Math.PI * 2);
  else if (f.state === 'block') ctx.arc(26, -78, 8, 0, Math.PI * 2);
  else ctx.arc(24, -70, 8, 0, Math.PI * 2);
  ctx.fill();
  // block shield shimmer
  if (f.state === 'block') {
    ctx.strokeStyle = 'rgba(180,220,255,0.85)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(30, -88, 26, -1.2, 1.2); ctx.stroke();
  }
  // special charge glow
  if (f.atk === 'special' && f.state === 'attack' && f.t <= m.startup) {
    ctx.save();
    ctx.shadowColor = f.glow; ctx.shadowBlur = 22;
    ctx.fillStyle = f.glow;
    ctx.beginPath(); ctx.arc(30, -84, 8 + f.t * 0.7, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawProjectiles() {
  for (const p of S.projectiles) {
    ctx.save();
    ctx.shadowColor = p.owner.glow; ctx.shadowBlur = 20;
    if (p.kind === 'flame') {
      const g = ctx.createRadialGradient(p.x, p.y, 2, p.x, p.y, 20);
      g.addColorStop(0, '#fff3b0'); g.addColorStop(0.4, '#ff8a1e'); g.addColorStop(1, 'rgba(255,60,10,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, 20, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd23e';
      ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = '#b8f1ff';
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.vx > 0 ? 0 : Math.PI);
      ctx.beginPath(); ctx.moveTo(18, 0); ctx.lineTo(-10, -9); ctx.lineTo(-16, 0); ctx.lineTo(-10, 9); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
}
function drawParticles() {
  for (const pt of S.particles) {
    const a = Math.max(0, pt.life / pt.max);
    ctx.globalAlpha = a;
    ctx.fillStyle = pt.color;
    if (pt.kind === 'flash') {
      const g = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, pt.size);
      g.addColorStop(0, 'rgba(255,255,255,' + a + ')');
      g.addColorStop(0.4, pt.color);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.globalAlpha = a;
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2); ctx.fill();
    } else if (pt.kind === 'spark') {
      ctx.save(); ctx.translate(pt.x, pt.y); ctx.rotate(pt.life * 0.4);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(0, 0, pt.size * 0.55, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = pt.color;
      ctx.fillRect(-pt.size, -1, pt.size * 2, 2);
      ctx.fillRect(-1, -pt.size, 2, pt.size * 2);
      ctx.restore();
    } else {
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.size, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.font = 'bold 20px Verdana, sans-serif'; ctx.textAlign = 'center';
  for (const d of S.dmgNums) {
    ctx.globalAlpha = Math.min(1, d.life / 20);
    ctx.fillStyle = d.color;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)'; ctx.lineWidth = 4;
    ctx.strokeText(d.txt, d.x, d.y);
    ctx.fillText(d.txt, d.x, d.y);
  }
  ctx.globalAlpha = 1;
}

function healthBar(x, y, w, f, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  rr(x - 3, y - 3, w + 6, 22, 6); ctx.fill();
  const pct = Math.max(0, f.hp / 100);
  ctx.fillStyle = '#3d0a0a';
  ctx.fillRect(x, y, w, 16);
  const grad = ctx.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, '#ffe14d'); grad.addColorStop(1, f.hp > 30 ? '#ff5a2a' : '#ff2a2a');
  ctx.fillStyle = grad;
  if (flip) ctx.fillRect(x + w * (1 - pct), y, w * pct, 16);
  else ctx.fillRect(x, y, w * pct, 16);
  // meter
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  rr(x - 3, y + 22, w * 0.7 + 6, 12, 5); ctx.fill();
  ctx.fillStyle = '#0a1a33';
  ctx.fillRect(x, y + 25, w * 0.7, 6);
  ctx.fillStyle = f.accent;
  ctx.fillRect(x, y + 25, w * 0.7 * (f.meter / 100), 6);
}
function drawHUD() {
  ctx.textAlign = 'left';
  ctx.font = 'bold 20px Verdana, sans-serif';
  ctx.fillStyle = S.f1.color;
  ctx.fillText(S.f1.name, 24, 34);
  ctx.textAlign = 'right';
  ctx.fillStyle = S.f2.color;
  ctx.fillText(S.f2.name, 936, 34);
  healthBar(24, 44, 360, S.f1, false);
  healthBar(576, 44, 360, S.f2, true);
  // round pips
  for (let i = 0; i < WIN_ROUNDS; i++) {
    ctx.fillStyle = i < S.f1.wins ? S.f1.accent : 'rgba(255,255,255,0.25)';
    ctx.beginPath(); ctx.arc(36 + i * 22, 84, 7, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = i < S.f2.wins ? S.f2.accent : 'rgba(255,255,255,0.25)';
    ctx.beginPath(); ctx.arc(924 - i * 22, 84, 7, 0, Math.PI * 2); ctx.fill();
  }
  // timer
  ctx.fillStyle = 'rgba(10,8,28,0.8)';
  rr(432, 30, 96, 52, 8); ctx.fill();
  ctx.strokeStyle = '#ffd678'; ctx.lineWidth = 2;
  rr(432, 30, 96, 52, 8); ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 34px Verdana, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText(String(Math.max(0, Math.ceil(S.timer / FPS))), 480, 68);
  ctx.font = 'bold 11px Verdana, sans-serif';
  ctx.fillStyle = '#ffd678';
  ctx.fillText('ROUND ' + S.round, 480, 96);
  // controls hint
  ctx.font = '11px Verdana, sans-serif'; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(200,200,230,0.75)';
  ctx.fillText('P1  A/D move · W jump · S block · F punch · G kick · H fireball', 240, 488);
  ctx.fillText('P2  ←/→ move · ↑ jump · ↓ block · , punch · . kick · / ice shard', 720, 488);
  // on-screen buttons
  for (const b of buttonRects()) {
    if (b.id === 'rematch') continue;
    const col = b.p === 1 ? S.f1.color : S.f2.color;
    ctx.fillStyle = 'rgba(10,8,28,0.75)';
    rr(b.x, b.y, b.w, b.h, 8); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2;
    rr(b.x, b.y, b.w, b.h, 8); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px Verdana, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(b.label, b.x + b.w / 2, b.y + 22);
  }
}
function drawBanner() {
  if (!S.banner) return;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.shadowColor = '#ff2e88'; ctx.shadowBlur = 24;
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 64px Verdana, sans-serif';
  ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.lineWidth = 8;
  ctx.strokeText(S.banner, 480, 250);
  ctx.fillText(S.banner, 480, 250);
  ctx.restore();
  if (S.bannerSub) {
    ctx.fillStyle = '#ffd678';
    ctx.font = 'bold 22px Verdana, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(S.bannerSub, 480, 292);
  }
  if (S.phase === 'matchEnd') {
    ctx.fillStyle = 'rgba(10,8,28,0.8)';
    rr(400, 330, 160, 46, 10); ctx.fill();
    ctx.strokeStyle = '#ffd678'; ctx.lineWidth = 2;
    rr(400, 330, 160, 46, 10); ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px Verdana, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('REMATCH', 480, 359);
  }
}
function drawTitle() {
  ctx.fillStyle = 'rgba(8,6,24,0.82)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.save();
  ctx.shadowColor = '#ff2e88'; ctx.shadowBlur = 30;
  ctx.fillStyle = '#ff5a2a';
  ctx.font = 'bold 72px Verdana, sans-serif';
  ctx.fillText('EMBER', 330, 190);
  ctx.fillStyle = '#37b6ff';
  ctx.fillText('FROST', 640, 190);
  ctx.restore();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px Verdana, sans-serif';
  ctx.fillText('vs', 480, 190);
  ctx.fillStyle = '#ffd678';
  ctx.font = 'bold 34px Verdana, sans-serif';
  ctx.fillText('— NEON CLASH —', 480, 240);
  ctx.fillStyle = '#e8e8f8';
  ctx.font = '16px Verdana, sans-serif';
  ctx.fillText('A two-player fighting game on one keyboard. First to 2 rounds wins.', 480, 286);
  ctx.fillText('P1: A/D move · W jump · S block · F punch · G kick · H fireball', 480, 330);
  ctx.fillText('P2: ←/→ move · ↑ jump · ↓ block · , punch · . kick · / ice shard', 480, 358);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 22px Verdana, sans-serif';
  const pulse = 0.6 + 0.4 * Math.sin(S.frame * 0.08);
  ctx.globalAlpha = pulse;
  ctx.fillText('PRESS ENTER OR CLICK TO START', 480, 420);
  ctx.globalAlpha = 1;
}
function render() {
  ctx.clearRect(0, 0, W, H);
  drawBackground();
  drawFighter(S.f2);
  drawFighter(S.f1);
  drawProjectiles();
  drawParticles();
  if (S.phase !== 'title') drawHUD();
  drawBanner();
  if (S.phase === 'title') drawTitle();
}

/* ---- deterministic screenshot scenes: real sim, seeded, best frame kept ---- */
function shotScene(kind) {
  rng = mulberry32(20261129);
  S = newState();
  S.autoAI = false;
  S.f1.aiSkill = AI_STRONG; S.f2.aiSkill = AI_MED;
  if (kind === 'end') { S.f2.aiSkill = AI_WEAK; }
  S.phase = 'intro'; S.phaseT = 0;
  let best = null, bestScore = -1;
  const score = () => {
    let s = 0;
    if (S.particles.some((p) => p.kind === 'spark')) s += 1000;
    if (S.projectiles.length) s += 300;
    if (S.f1.state === 'attack' || S.f2.state === 'attack') s += 200;
    s += Math.max(0, 200 - Math.abs(S.f1.x - S.f2.x));
    s += (100 - Math.min(S.f1.hp, S.f2.hp)) * 2;
    return s;
  };
  const maxSteps = kind === 'end' ? FPS * 150 : FPS * 30;
  for (let i = 0; i < maxSteps; i++) {
    step();
    if (kind === 'cover') {
      // run the whole scene and keep the single most dramatic frame
      if (S.phase === 'fight') {
        const sc = score();
        if (sc > bestScore) { bestScore = sc; best = structuredClone(S); }
      }
    } else if (kind === 'play') {
      if (S.phase === 'fight' && S.frame >= FPS * 9) { best = structuredClone(S); break; }
    } else if (kind === 'end') {
      if (S.phase === 'roundEnd' && S.phaseT >= 40) { best = structuredClone(S); break; }
    }
    if (S.phase === 'matchEnd') { if (!best) best = structuredClone(S); break; }
  }
  if (!best) best = structuredClone(S);
  S = best;
  render();
}

/* ---- main loop ---- */
const params = new URLSearchParams(location.search);
const shot = params.get('shot');
if (shot) { const h = document.getElementById('hint'); if (h) h.style.display = 'none'; }
if (shot === 'cover' || shot === 'play' || shot === 'end') {
  shotScene(shot);
} else {
  if (AUTO) { S.phase = 'intro'; S.phaseT = 0; S.autoAI = true; }
  let last = performance.now(), acc = 0;
  function loop(now) {
    acc += Math.min(100, now - last); last = now;
    while (acc >= 1000 / FPS) { step(); acc -= 1000 / FPS; }
    render();
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
