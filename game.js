const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const GRAVITY = 0.72;
const GROUND_Y = 305;
const DAMAGE_PER_HIT = 11;
const FIXED_ROOM_ID = '123';

let gameOver = false;
let timer = 60;
let timerInterval;
let lastSyncTime = 0;
let rxCount = 0;
let hitstopFrames = 0;
let particles = [];

// --- MULTIJUGADOR P2P (PeerJS con ID fijo '123' para pruebas) ---
const ICE_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
      {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      },
    ],
  },
};

let peer = null;
let conn = null;
let role = 'local'; // 'local', 'host' (P1 Ignis), 'guest' (P2 Kage)
let handshakeInterval = null;

const statusEl = document.getElementById('status');

function initPeer(preferredId) {
  if (peer) {
    try { peer.destroy(); } catch (_) {}
  }

  peer = preferredId ? new Peer(preferredId, ICE_CONFIG) : new Peer(ICE_CONFIG);

  peer.on('open', (id) => {
    document.getElementById('my-id').textContent = id;
    if (id === FIXED_ROOM_ID) {
      statusEl.textContent = 'Sala lista con ID 123 (IGNIS vs KAGE). Esperando Jugador 2...';
    }
  });

  peer.on('error', (err) => {
    console.warn('Peer error:', err.type);
    if (err.type === 'unavailable-id' && preferredId === FIXED_ROOM_ID) {
      initPeer(null);
      statusEl.textContent = 'ID 123 activo como Host. Escribe 123 y pulsa Unirse.';
    } else {
      statusEl.textContent = '⚠️ Error P2P: ' + err.type;
    }
  });

  peer.on('connection', (connection) => {
    if (conn && conn.open) conn.close();
    conn = connection;
    role = 'host';
    rxCount = 0;
    statusEl.textContent = '⏳ Jugador 2 (KAGE) entrando a la sala...';
    setupConnection();
  });
}

initPeer(FIXED_ROOM_ID);

document.getElementById('copy-btn').onclick = () => {
  const id = document.getElementById('my-id').textContent;
  if (!id || id === 'Generando...') return;
  navigator.clipboard.writeText(id);
  document.getElementById('copy-btn').textContent = '¡Copiado!';
  setTimeout(() => (document.getElementById('copy-btn').textContent = 'Copiar'), 1500);
};

document.getElementById('connect-btn').onclick = () => {
  const targetId = document.getElementById('peer-id-input').value.trim() || FIXED_ROOM_ID;
  if (peer && peer.id === targetId) {
    statusEl.textContent = '⚠️ No puedes unirte a tu propio ID. Abre otra pestaña o dispositivo.';
    return;
  }
  if (conn && conn.open) conn.close();
  role = 'guest';
  rxCount = 0;
  statusEl.textContent = '⏳ Conectando a sala ' + targetId + '...';
  conn = peer.connect(targetId, { reliable: false, serialization: 'json' });
  setupConnection();
};

function updateConnectionStatus() {
  const roleLabel =
    role === 'host'
      ? '🟢 Eres IGNIS (P1) vs KAGE (P2)'
      : '🟢 Eres KAGE (P2) vs IGNIS (P1)';
  statusEl.textContent = `${roleLabel} · Paquetes: ${rxCount}`;
}

function setupConnection() {
  conn.on('open', () => {
    updateConnectionStatus();
    clearInterval(handshakeInterval);

    if (role === 'host') {
      resetGame(true);
    } else {
      handshakeInterval = setInterval(() => {
        if (conn && conn.open && rxCount === 0) {
          conn.send({ type: 'hello' });
        } else {
          clearInterval(handshakeInterval);
        }
      }, 400);
      conn.send({ type: 'hello' });
    }
  });

  conn.on('close', () => {
    clearInterval(handshakeInterval);
    role = 'local';
    statusEl.textContent = '🔴 Rival desconectado. Volviste a modo local.';
  });

  conn.on('error', (err) => {
    console.error('Conn error:', err);
    statusEl.textContent = '⚠️ Error en canal de datos P2P.';
  });

  conn.on('data', (data) => {
    if (!data || typeof data !== 'object') return;
    rxCount++;
    if (rxCount === 1 || rxCount % 30 === 0) {
      updateConnectionStatus();
    }

    if (data.type === 'hello' && role === 'host') {
      resetGame(true);
    } else if (data.type === 'sync') {
      if (role === 'host') {
        p2.vx = data.x - p2.x;
        p2.x = data.x;
        p2.y = data.y;
        p2.facing = data.facing;
        if (data.attack) {
          p2.attack();
        }
      } else if (role === 'guest') {
        p1.vx = data.x - p1.x;
        p1.x = data.x;
        p1.y = data.y;
        p1.facing = data.facing;
        if (data.attack) {
          p1.forceAttackVisual();
        }
        if (typeof data.p1Health === 'number') p1.health = data.p1Health;
        if (typeof data.p2Health === 'number') p2.health = data.p2Health;
        updateHealthUI();

        if ((p1.health <= 0 || p2.health <= 0) && !gameOver) {
          endGame();
        }
      }
    } else if (data.type === 'knockback' && role === 'guest') {
      p2.vx = data.vx;
      p2.vy = data.vy || -4;
      p2.knockbackTimer = 10;
      p2.hurtFlash = 10;
      spawnHitParticles(p2.x + p2.width / 2, p2.y + 40, '#22d3ee');
    } else if (data.type === 'timer' && role === 'guest') {
      timer = data.timer;
      document.getElementById('timer').textContent = timer;
      if (data.gameOver && !gameOver) {
        endGame();
      }
    } else if (data.type === 'restart') {
      resetGame(false);
    }
  });
}

// --- PARTÍCULAS DE IMPACTO ---
function spawnHitParticles(x, y, color) {
  for (let i = 0; i < 10; i++) {
    const angle = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.4;
    const speed = 2.5 + Math.random() * 4;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.5,
      size: 6,
      life: 16,
      color,
    });
  }
}

function updateAndDrawParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    pt.x += pt.vx;
    pt.y += pt.vy;
    pt.vy += 0.25;
    pt.life--;
    ctx.fillStyle = pt.color;
    ctx.fillRect(Math.round(pt.x), Math.round(pt.y), pt.size, pt.size);
    if (pt.life <= 0) {
      particles.splice(i, 1);
    }
  }
}

// --- CLASE LUCHADOR ESTILO BRAWLHALLA ---
class Fighter {
  constructor({ name, archetype, x, facing }) {
    this.name = name;
    this.archetype = archetype; // 'ignis' | 'kage'
    this.startX = x;
    this.x = x;
    this.width = 46;
    this.height = 92;
    this.y = GROUND_Y - this.height;
    this.vx = 0;
    this.vy = 0;
    this.knockbackTimer = 0;
    this.facing = facing;
    this.health = 100;
    this.isAttacking = false;
    this.canDealDamage = false;
    this.attackCooldown = false;
    this.animCycle = 0;
    this.hurtFlash = 0;
    this.scarfWave = 0;
  }

  getBodyBox() {
    return {
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
    };
  }

  getAttackBox() {
    const reach = this.archetype === 'kage' ? 68 : 60;
    return {
      x: this.facing === 1 ? this.x + this.width - 2 : this.x - reach + 2,
      y: this.y + 22,
      width: reach,
      height: 36,
    };
  }

  attack() {
    if (this.attackCooldown || gameOver) return false;
    this.isAttacking = true;
    this.canDealDamage = true;
    this.attackCooldown = true;
    setTimeout(() => {
      this.isAttacking = false;
      this.canDealDamage = false;
    }, 170);
    setTimeout(() => {
      this.attackCooldown = false;
    }, 360);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 170);
  }

  update() {
    if (this.knockbackTimer > 0) this.knockbackTimer--;
    if (this.hurtFlash > 0) this.hurtFlash--;

    this.x += this.vx;
    this.y += this.vy;

    if (this.x < 12) this.x = 12;
    if (this.x + this.width > canvas.width - 12) this.x = canvas.width - 12 - this.width;

    if (this.y + this.height < GROUND_Y) {
      this.vy += GRAVITY;
    } else {
      this.vy = 0;
      this.y = GROUND_Y - this.height;
    }

    this.animCycle += 0.22;
    this.scarfWave += 0.28 + Math.abs(this.vx) * 0.04;
  }

  px(rx, ry, rw, rh, color) {
    // Dibuja rectángulos alineados a píxel con inversión horizontal según facing
    ctx.fillStyle = color;
    const cx = this.x + this.width / 2;
    const drawX =
      this.facing === 1
        ? cx + rx
        : cx - rx - rw;
    ctx.fillRect(Math.round(drawX), Math.round(this.y + ry), Math.round(rw), Math.round(rh));
  }

  drawIgnis(bob, stride, airOffset) {
    // Bufanda/cinta carmesí ondeante detrás
    const wave1 = Math.sin(this.scarfWave) * 5;
    const wave2 = Math.cos(this.scarfWave + 1) * 6;
    this.px(-24, 22 + bob + wave1 * 0.4, 14, 6, '#dc2626');
    this.px(-34, 25 + bob + wave2 * 0.6, 12, 5, '#ef4444');

    // Pierna trasera y delantera (estilo brawlhalla alargado y expresivo)
    this.px(-12 - stride * 8, 58 + airOffset * 4, 10, 26, '#f8fafc');
    this.px(-13 - stride * 8, 82 + airOffset * 4, 12, 8, '#991b1b');

    this.px(2 + stride * 8, 58 - airOffset * 3, 10, 26, '#f8fafc');
    this.px(1 + stride * 8, 82 - airOffset * 3, 12, 8, '#b91c1c');

    // Torso con gi blanco y fajín rojo/dorado
    this.px(-13, 34 + bob, 26, 26, '#f8fafc');
    this.px(-13, 52 + bob, 26, 6, '#dc2626');
    this.px(-4, 52 + bob, 8, 6, '#facc15');

    // Cabeza grande estilizada tipo Brawlhalla
    this.px(-15, 6 + bob, 30, 28, '#fdba74');
    // Banda en la frente
    this.px(-16, 12 + bob, 32, 6, '#ef4444');
    // Cabello puntiagudo oscuro
    this.px(-16, 0 + bob, 32, 12, '#18181b');
    this.px(-20, 4 + bob, 8, 8, '#27272a');
    this.px(12, 3 + bob, 8, 8, '#27272a');
    // Ojos expresivos
    this.px(4, 19 + bob, 8, 6, '#18181b');
    this.px(6, 20 + bob, 4, 3, '#ffffff');
    this.px(-8, 19 + bob, 5, 5, '#18181b');

    // Brazo y guante dorado (se estira al golpear)
    if (this.isAttacking) {
      this.px(10, 32 + bob, 34, 12, '#fdba74');
      this.px(38, 28 + bob, 18, 18, '#facc15');
      // Ráfaga de fuego en el puño
      this.px(44, 24 + bob, 22, 24, 'rgba(249, 115, 22, 0.85)');
      this.px(52, 28 + bob, 16, 16, '#fef08a');
    } else {
      this.px(6, 38 + bob - stride * 4, 14, 10, '#fdba74');
      this.px(16, 36 + bob - stride * 4, 12, 12, '#facc15');
    }
  }

  drawKage(bob, stride, airOffset) {
    // Bufanda violeta larga tipo ninja de brawlhalla
    const w1 = Math.sin(this.scarfWave) * 6;
    const w2 = Math.cos(this.scarfWave + 1.2) * 8;
    this.px(-28, 20 + bob + w1 * 0.5, 16, 7, '#7c3aed');
    this.px(-42, 23 + bob + w2 * 0.7, 16, 6, '#6d28d9');

    // Piernas estilizadas
    this.px(-12 - stride * 9, 58 + airOffset * 4, 10, 26, '#1e293b');
    this.px(-13 - stride * 9, 82 + airOffset * 4, 12, 8, '#09090b');

    this.px(2 + stride * 9, 58 - airOffset * 3, 10, 26, '#1e293b');
    this.px(1 + stride * 9, 82 - airOffset * 3, 12, 8, '#09090b');

    // Torso con armadura oscura y acento azul cobalto
    this.px(-13, 34 + bob, 26, 26, '#1e293b');
    this.px(-10, 38 + bob, 20, 10, '#2563eb');
    this.px(-13, 53 + bob, 26, 5, '#09090b');

    // Cabeza con capucha y visor cian brillante
    this.px(-15, 6 + bob, 30, 28, '#1d4ed8');
    this.px(-18, 2 + bob, 10, 10, '#2563eb');
    this.px(8, 3 + bob, 8, 8, '#2563eb');
    // Visor iluminado
    this.px(-4, 17 + bob, 19, 8, '#0891b2');
    this.px(1, 19 + bob, 13, 4, '#22d3ee');

    // Brazo y tajo de hoja energética
    if (this.isAttacking) {
      this.px(10, 32 + bob, 26, 10, '#1e293b');
      // Hoja / arco de energía cian
      this.px(32, 18 + bob, 8, 36, '#e2e8f0');
      this.px(38, 12 + bob, 24, 48, 'rgba(34, 211, 238, 0.75)');
      this.px(46, 20 + bob, 14, 32, '#ecfeff');
    } else {
      this.px(6, 38 + bob + stride * 3, 14, 9, '#1e293b');
      this.px(16, 34 + bob + stride * 3, 6, 16, '#94a3b8');
    }
  }

  draw() {
    // Sombra bajo los pies
    ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
    ctx.fillRect(Math.round(this.x + 3), GROUND_Y - 2, this.width - 6, 6);

    const isMoving = Math.abs(this.vx) > 0.6;
    const isAir = this.y + this.height < GROUND_Y;
    const bob = !isMoving && !isAir ? Math.round(Math.sin(this.animCycle) * 2.5) : 0;
    const stride = isMoving && !isAir ? Math.sin(this.animCycle * 1.4) : 0;
    const airOffset = isAir ? Math.sign(this.vy || -1) : 0;

    if (this.archetype === 'ignis') {
      this.drawIgnis(bob, stride, airOffset);
    } else {
      this.drawKage(bob, stride, airOffset);
    }

    // Flash blanco al recibir impacto
    if (this.hurtFlash > 0 && this.hurtFlash % 2 === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillRect(this.x - 4, this.y, this.width + 8, this.height);
    }

    // Nombre sobre el luchador
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(this.name, this.x + this.width / 2, this.y - 6);
  }
}

const p1 = new Fighter({ name: 'IGNIS', archetype: 'ignis', x: 150, facing: 1 });
const p2 = new Fighter({ name: 'KAGE', archetype: 'kage', x: 600, facing: -1 });

// --- CONTROLES (TECLADO + TÁCTIL) ---
const keys = {};

function getControlledFighter() {
  return role === 'guest' ? p2 : p1;
}

function handleAttackInput() {
  const me = getControlledFighter();
  const started = me.attack();
  if (started && (role === 'host' || role === 'guest')) {
    sendSync(true);
  }
}

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;

  if (role === 'local') {
    if (e.code === 'Space') p1.attack();
    if (e.code === 'Enter') p2.attack();
  } else if (e.code === 'Space' || e.code === 'Enter') {
    handleAttackInput();
  }
});

window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
});

function bindTouchButton(id, actionType) {
  const btn = document.getElementById(id);
  if (!btn) return;

  const press = (e) => {
    e.preventDefault();
    btn.classList.add('active');
    if (actionType === 'left') keys.touchLeft = true;
    if (actionType === 'right') keys.touchRight = true;
    if (actionType === 'jump') keys.touchJump = true;
    if (actionType === 'attack') handleAttackInput();
  };

  const release = (e) => {
    e.preventDefault();
    btn.classList.remove('active');
    if (actionType === 'left') keys.touchLeft = false;
    if (actionType === 'right') keys.touchRight = false;
    if (actionType === 'jump') keys.touchJump = false;
  };

  btn.addEventListener('touchstart', press, { passive: false });
  btn.addEventListener('touchend', release, { passive: false });
  btn.addEventListener('touchcancel', release, { passive: false });
  btn.addEventListener('mousedown', press);
  btn.addEventListener('mouseup', release);
  btn.addEventListener('mouseleave', release);
}

bindTouchButton('btn-left', 'left');
bindTouchButton('btn-right', 'right');
bindTouchButton('btn-jump', 'jump');
bindTouchButton('btn-attack', 'attack');

function sendSync(attack = false) {
  if (!conn || !conn.open) return;
  const me = getControlledFighter();
  const payload = {
    type: 'sync',
    x: me.x,
    y: me.y,
    facing: me.facing,
    attack,
  };

  if (role === 'host') {
    payload.p1Health = p1.health;
    payload.p2Health = p2.health;
  }

  conn.send(payload);
}

function boxesOverlap(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

// Knockback escalado estilo Brawlhalla (más empuje cuando el rival tiene poca vida)
function checkAttackHit(attacker, defender) {
  if (!attacker.canDealDamage || gameOver) return;
  if (boxesOverlap(attacker.getAttackBox(), defender.getBodyBox())) {
    attacker.canDealDamage = false;
    defender.health = Math.max(0, defender.health - DAMAGE_PER_HIT);

    const missingRatio = (100 - defender.health) / 100;
    const kbVx = attacker.facing * (7 + missingRatio * 10);
    const kbVy = -(3 + missingRatio * 5);

    defender.vx = kbVx;
    defender.vy = kbVy;
    defender.knockbackTimer = 10;
    defender.hurtFlash = 10;
    hitstopFrames = 3;

    const sparkColor = attacker.archetype === 'ignis' ? '#f97316' : '#22d3ee';
    spawnHitParticles(defender.x + defender.width / 2, defender.y + 38, sparkColor);
    updateHealthUI();

    if (role === 'host' && conn && conn.open) {
      if (defender === p2) {
        conn.send({ type: 'knockback', vx: kbVx, vy: kbVy });
      }
      sendSync(false);
    }

    if (defender.health <= 0) {
      endGame();
    }
  }
}

function updateHealthUI() {
  document.getElementById('p1-health').style.width = p1.health + '%';
  document.getElementById('p2-health').style.width = p2.health + '%';
}

function endGame() {
  if (gameOver) return;
  gameOver = true;
  clearInterval(timerInterval);
  const overlay = document.getElementById('overlay');
  const text = document.getElementById('winner-text');
  if (p1.health > p2.health) text.textContent = '🏆 ¡Gana IGNIS (P1)!';
  else if (p2.health > p1.health) text.textContent = '🏆 ¡Gana KAGE (P2)!';
  else text.textContent = '🤝 ¡Empate!';
  overlay.classList.remove('hidden');

  if (role === 'host' && conn && conn.open) {
    conn.send({ type: 'timer', timer, gameOver: true });
  }
}

function resetGame(notifyPeer = true) {
  gameOver = false;
  timer = 60;
  particles = [];
  hitstopFrames = 0;
  document.getElementById('timer').textContent = timer;
  document.getElementById('overlay').classList.add('hidden');

  p1.x = p1.startX; p1.y = GROUND_Y - p1.height; p1.health = 100; p1.vx = 0; p1.vy = 0; p1.knockbackTimer = 0; p1.hurtFlash = 0;
  p2.x = p2.startX; p2.y = GROUND_Y - p2.height; p2.health = 100; p2.vx = 0; p2.vy = 0; p2.knockbackTimer = 0; p2.hurtFlash = 0;
  updateHealthUI();

  clearInterval(timerInterval);
  if (role !== 'guest') {
    timerInterval = setInterval(() => {
      if (gameOver) return;
      timer--;
      document.getElementById('timer').textContent = timer;
      if (role === 'host' && conn && conn.open) {
        conn.send({ type: 'timer', timer, gameOver: false });
      }
      if (timer <= 0) endGame();
    }, 1000);
  }

  if (notifyPeer && conn && conn.open) {
    conn.send({ type: 'restart' });
  }
}

document.getElementById('restart-btn').onclick = () => resetGame(true);

function applyFighterMovement(fighter, useArrowKeys) {
  if (fighter.knockbackTimer > 0) return;

  fighter.vx = 0;
  const left = keys.touchLeft || keys['KeyA'] || (useArrowKeys && keys['ArrowLeft']);
  const right = keys.touchRight || keys['KeyD'] || (useArrowKeys && keys['ArrowRight']);
  const jump = keys.touchJump || keys['KeyW'] || (useArrowKeys && keys['ArrowUp']);

  if (left) {
    fighter.vx = -5.5;
    fighter.facing = -1;
  }
  if (right) {
    fighter.vx = 5.5;
    fighter.facing = 1;
  }
  if (jump && fighter.y + fighter.height >= GROUND_Y) {
    fighter.vy = -14.5;
  }
}

function drawArenaFloor() {
  // Plataforma flotante tipo arena Brawlhalla
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(24, GROUND_Y, canvas.width - 48, 5);

  ctx.fillStyle = '#1e293b';
  ctx.fillRect(24, GROUND_Y + 5, canvas.width - 48, 22);

  ctx.fillStyle = '#020617';
  for (let x = 36; x < canvas.width - 48; x += 40) {
    ctx.fillRect(x, GROUND_Y + 10, 20, 10);
  }
}

// --- BUCLE PRINCIPAL ---
function loop(now = 0) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawArenaFloor();

  if (hitstopFrames > 0) {
    hitstopFrames--;
    p1.draw();
    p2.draw();
    updateAndDrawParticles();
    requestAnimationFrame(loop);
    return;
  }

  if (!gameOver) {
    if (role === 'local') {
      applyFighterMovement(p1, false);
      applyFighterMovement(p2, true);
      p1.update();
      p2.update();
      checkAttackHit(p1, p2);
      checkAttackHit(p2, p1);
    } else if (role === 'host') {
      applyFighterMovement(p1, false);
      p1.update();
      p2.animCycle += 0.2;
      p2.scarfWave += 0.25;
      p2.vx *= 0.55;

      checkAttackHit(p1, p2);
      checkAttackHit(p2, p1);

      if (now - lastSyncTime >= 40) {
        lastSyncTime = now;
        sendSync(false);
      }
    } else if (role === 'guest') {
      applyFighterMovement(p2, true);
      p2.update();
      p1.animCycle += 0.2;
      p1.scarfWave += 0.25;
      p1.vx *= 0.55;

      if (now - lastSyncTime >= 40) {
        lastSyncTime = now;
        sendSync(false);
      }
    }
  }

  p1.draw();
  p2.draw();
  updateAndDrawParticles();
  requestAnimationFrame(loop);
}

resetGame(false);
requestAnimationFrame(loop);
