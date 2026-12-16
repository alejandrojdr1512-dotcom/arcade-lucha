const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = true;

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
      spawnHitParticles(p2.x + p2.width / 2, p2.y + 42, '#22d3ee');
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

// --- PARTÍCULAS SUAVES DE IMPACTO ---
function spawnHitParticles(x, y, color) {
  for (let i = 0; i < 12; i++) {
    const angle = (Math.PI * 2 * i) / 12 + (Math.random() - 0.5) * 0.35;
    const speed = 2.5 + Math.random() * 4.5;
    particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 1.5,
      radius: 4 + Math.random() * 3,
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

    ctx.save();
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.radius, 0, Math.PI * 2);
    ctx.fillStyle = pt.color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
    ctx.restore();

    if (pt.life <= 0) {
      particles.splice(i, 1);
    }
  }
}

// --- CLASE LUCHADOR ESTILO ILUSTRACIÓN BRAWLHALLA (NO PIXEL ART) ---
class Fighter {
  constructor({ name, archetype, x, facing }) {
    this.name = name;
    this.archetype = archetype; // 'ignis' | 'kage'
    this.startX = x;
    this.x = x;
    this.width = 48;
    this.height = 94;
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
    const reach = this.archetype === 'kage' ? 74 : 64;
    return {
      x: this.facing === 1 ? this.x + this.width - 2 : this.x - reach + 2,
      y: this.y + 20,
      width: reach,
      height: 40,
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
    }, 175);
    setTimeout(() => {
      this.attackCooldown = false;
    }, 360);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 175);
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

  // Dibuja forma redondeada con contorno grueso estilo cómic/Brawlhalla
  shape(rx, ry, rw, rh, fill, stroke = '#111827', radius = 6, lineWidth = 3) {
    const cx = this.x + this.width / 2;
    const drawX = this.facing === 1 ? cx + rx : cx - rx - rw;
    const drawY = this.y + ry;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(drawX, drawY, rw, rh, Math.min(radius, rw / 2, rh / 2));
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke && lineWidth > 0) {
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = stroke;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  drawIgnis(bob, stride, airOffset) {
    const w1 = Math.sin(this.scarfWave) * 5;
    const w2 = Math.cos(this.scarfWave + 1.1) * 7;

    // Cinta/bufanda roja ondeante detrás
    ctx.save();
    const cx = this.x + this.width / 2;
    const s = this.facing;
    ctx.beginPath();
    ctx.moveTo(cx - 10 * s, this.y + 28 + bob);
    ctx.quadraticCurveTo(cx - 28 * s, this.y + 22 + bob + w1, cx - 44 * s, this.y + 30 + bob + w2);
    ctx.lineTo(cx - 42 * s, this.y + 39 + bob + w2);
    ctx.quadraticCurveTo(cx - 26 * s, this.y + 31 + bob + w1, cx - 10 * s, this.y + 36 + bob);
    ctx.closePath();
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#111827';
    ctx.stroke();
    ctx.restore();

    // Pierna trasera y bota
    this.shape(-14 - stride * 8, 60 + airOffset * 4, 11, 22, '#f8fafc', '#111827', 5, 3);
    this.shape(-16 - stride * 8, 78 + airOffset * 4, 15, 13, '#b91c1c', '#111827', 5, 3);

    // Pierna delantera y bota
    this.shape(3 + stride * 8, 60 - airOffset * 3, 11, 22, '#f8fafc', '#111827', 5, 3);
    this.shape(2 + stride * 8, 78 - airOffset * 3, 15, 13, '#dc2626', '#111827', 5, 3);

    // Torso compacto estilo brawler con cinturón dorado
    this.shape(-15, 36 + bob, 30, 27, '#f8fafc', '#111827', 8, 3);
    this.shape(-15, 55 + bob, 30, 7, '#dc2626', '#111827', 3, 2.5);
    this.shape(-5, 54 + bob, 10, 9, '#facc15', '#111827', 3, 2.5);

    // Cabeza grande expresiva tipo Brawlhalla
    this.shape(-19, 4 + bob, 38, 34, '#fdba74', '#111827', 14, 3.2);

    // Cabello con picos estilizados
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - 20 * s, this.y + 14 + bob);
    ctx.lineTo(cx - 26 * s, this.y + 3 + bob);
    ctx.lineTo(cx - 14 * s, this.y + 6 + bob);
    ctx.lineTo(cx - 10 * s, this.y - 5 + bob);
    ctx.lineTo(cx + 2 * s, this.y + 2 + bob);
    ctx.lineTo(cx + 14 * s, this.y - 4 + bob);
    ctx.lineTo(cx + 21 * s, this.y + 10 + bob);
    ctx.quadraticCurveTo(cx + 8 * s, this.y + 14 + bob, cx - 20 * s, this.y + 14 + bob);
    ctx.closePath();
    ctx.fillStyle = '#1f2937';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#111827';
    ctx.stroke();
    ctx.restore();

    // Banda en la frente
    this.shape(-18, 12 + bob, 36, 6, '#ef4444', '#111827', 3, 2.5);

    // Ojos grandes de caricatura y ceja resuelta
    this.shape(4, 20 + bob, 9, 9, '#ffffff', '#111827', 4, 2.5);
    this.shape(7, 22 + bob, 5, 5, '#111827', null, 2.5, 0);
    this.shape(-8, 21 + bob, 7, 7, '#ffffff', '#111827', 3, 2);
    this.shape(-6, 23 + bob, 4, 4, '#111827', null, 2, 0);

    // Brazo y guante ígneo
    if (this.isAttacking) {
      this.shape(10, 34 + bob, 32, 13, '#fdba74', '#111827', 6, 3);
      this.shape(36, 29 + bob, 21, 21, '#facc15', '#111827', 8, 3);

      // Arco de llama estilizado
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx + 54 * s, this.y + 20 + bob);
      ctx.quadraticCurveTo(cx + 76 * s, this.y + 39 + bob, cx + 54 * s, this.y + 58 + bob);
      ctx.quadraticCurveTo(cx + 62 * s, this.y + 39 + bob, cx + 54 * s, this.y + 20 + bob);
      ctx.closePath();
      ctx.fillStyle = '#f97316';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#fef08a';
      ctx.stroke();
      ctx.restore();
    } else {
      this.shape(7, 40 + bob - stride * 4, 14, 11, '#fdba74', '#111827', 5, 2.8);
      this.shape(16, 37 + bob - stride * 4, 15, 15, '#facc15', '#111827', 6, 3);
    }
  }

  drawKage(bob, stride, airOffset) {
    const w1 = Math.sin(this.scarfWave) * 6;
    const w2 = Math.cos(this.scarfWave + 1.2) * 8;
    const cx = this.x + this.width / 2;
    const s = this.facing;

    // Bufanda violeta larga con movimiento fluido
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - 10 * s, this.y + 28 + bob);
    ctx.quadraticCurveTo(cx - 32 * s, this.y + 18 + bob + w1, cx - 50 * s, this.y + 28 + bob + w2);
    ctx.lineTo(cx - 48 * s, this.y + 38 + bob + w2);
    ctx.quadraticCurveTo(cx - 30 * s, this.y + 29 + bob + w1, cx - 10 * s, this.y + 36 + bob);
    ctx.closePath();
    ctx.fillStyle = '#8b5cf6';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#111827';
    ctx.stroke();
    ctx.restore();

    // Piernas estilizadas con botas oscuras
    this.shape(-14 - stride * 9, 60 + airOffset * 4, 11, 22, '#1e293b', '#111827', 5, 3);
    this.shape(-16 - stride * 9, 78 + airOffset * 4, 15, 13, '#0f172a', '#111827', 5, 3);

    this.shape(3 + stride * 9, 60 - airOffset * 3, 11, 22, '#1e293b', '#111827', 5, 3);
    this.shape(2 + stride * 9, 78 - airOffset * 3, 15, 13, '#1d4ed8', '#111827', 5, 3);

    // Torso con armadura azul cobalto y negro
    this.shape(-15, 36 + bob, 30, 27, '#1e293b', '#111827', 8, 3);
    this.shape(-12, 39 + bob, 24, 12, '#2563eb', '#111827', 5, 2.5);
    this.shape(-15, 55 + bob, 30, 7, '#09090b', '#111827', 3, 2.5);

    // Cabeza grande con capucha y picos laterales
    this.shape(-19, 4 + bob, 38, 34, '#2563eb', '#111827', 14, 3.2);
    this.shape(-25, 4 + bob, 11, 11, '#1d4ed8', '#111827', 5, 2.8);
    this.shape(14, 5 + bob, 10, 10, '#1d4ed8', '#111827', 5, 2.8);

    // Visor cian brillante estilo Brawlhalla
    this.shape(-4, 18 + bob, 22, 10, '#0891b2', '#111827', 5, 2.5);
    this.shape(1, 20 + bob, 15, 5, '#22d3ee', null, 3, 0);

    // Ataque con hoja / medialuna energética cian
    if (this.isAttacking) {
      this.shape(10, 34 + bob, 28, 12, '#1e293b', '#111827', 6, 3);

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx + 34 * s, this.y + 38 + bob, 32, -0.75, 0.75, s === -1);
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#22d3ee';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx + 34 * s, this.y + 38 + bob, 32, -0.65, 0.65, s === -1);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    } else {
      this.shape(7, 40 + bob + stride * 3, 14, 10, '#1e293b', '#111827', 5, 2.8);
      this.shape(17, 35 + bob + stride * 3, 8, 16, '#94a3b8', '#111827', 3, 2.5);
    }
  }

  draw() {
    // Sombra ovalada bajo el luchador
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(this.x + this.width / 2, GROUND_Y + 1, this.width * 0.52, 6, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
    ctx.fill();
    ctx.restore();

    const isMoving = Math.abs(this.vx) > 0.6;
    const isAir = this.y + this.height < GROUND_Y;
    const bob = !isMoving && !isAir ? Math.sin(this.animCycle) * 2.5 : 0;
    const stride = isMoving && !isAir ? Math.sin(this.animCycle * 1.4) : 0;
    const airOffset = isAir ? Math.sign(this.vy || -1) : 0;

    if (this.archetype === 'ignis') {
      this.drawIgnis(bob, stride, airOffset);
    } else {
      this.drawKage(bob, stride, airOffset);
    }

    // Destello blanco al recibir daño
    if (this.hurtFlash > 0 && this.hurtFlash % 2 === 0) {
      this.shape(-18, 4, 36, 86, 'rgba(255, 255, 255, 0.55)', null, 10, 0);
    }

    // Etiqueta con nombre arriba
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#090d16';
    ctx.strokeText(this.name, this.x + this.width / 2, this.y - 8);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(this.name, this.x + this.width / 2, this.y - 8);
    ctx.restore();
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
    spawnHitParticles(defender.x + defender.width / 2, defender.y + 42, sparkColor);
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
  ctx.save();
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

  // Plataforma estilizada con borde brillante y base sólida
  ctx.beginPath();
  ctx.roundRect(24, GROUND_Y, canvas.width - 48, 28, 8);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#38bdf8';
  ctx.stroke();

  ctx.beginPath();
  ctx.roundRect(24, GROUND_Y, canvas.width - 48, 7, 4);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();
  ctx.restore();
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
