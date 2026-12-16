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
let role = 'local'; // 'local' | 'host' (IGNIS) | 'guest' (KAGE)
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

// --- PARTÍCULAS DE IMPACTO ---
function spawnHitParticles(x, y, color) {
  for (let i = 0; i < 14; i++) {
    const angle = (Math.PI * 2 * i) / 14 + (Math.random() - 0.5) * 0.35;
    const speed = 2.5 + Math.random() * 4.8;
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
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#090d16';
    ctx.stroke();
    ctx.restore();

    if (pt.life <= 0) {
      particles.splice(i, 1);
    }
  }
}

// --- LUCHADORES ESTILO BRAWLHALLA EXPRESIVO ---
class Fighter {
  constructor({ name, archetype, x, facing }) {
    this.name = name;
    this.archetype = archetype; // 'ignis' | 'kage'
    this.startX = x;
    this.x = x;
    this.width = 50;
    this.height = 96;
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
    const reach = this.archetype === 'kage' ? 78 : 68;
    return {
      x: this.facing === 1 ? this.x + this.width - 2 : this.x - reach + 2,
      y: this.y + 18,
      width: reach,
      height: 44,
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
    }, 180);
    setTimeout(() => {
      this.attackCooldown = false;
    }, 360);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 180);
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

    this.animCycle += 0.24;
    this.scarfWave += 0.3 + Math.abs(this.vx) * 0.04;
  }

  // Transforma coordenadas locales (cx = centro en X, topY = base superior en Y) según facing
  withFighterSpace(bob, drawFn) {
    const cx = Math.round(this.x + this.width / 2);
    const topY = Math.round(this.y + bob);
    ctx.save();
    ctx.translate(cx, topY);
    ctx.scale(this.facing, 1);
    drawFn();
    ctx.restore();
  }

  drawIgnis(bob, stride, airOffset) {
    const w1 = Math.sin(this.scarfWave) * 6;
    const w2 = Math.cos(this.scarfWave + 1.2) * 8;
    const lean = this.isAttacking ? 5 : Math.abs(this.vx) > 0.6 ? 3 : 0;

    this.withFighterSpace(bob, () => {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Cinta roja con dos colas ondeantes
      ctx.beginPath();
      ctx.moveTo(-12, 26);
      ctx.quadraticCurveTo(-30, 18 + w1, -48, 25 + w2);
      ctx.lineTo(-45, 32 + w2);
      ctx.quadraticCurveTo(-29, 26 + w1, -12, 31);
      ctx.closePath();
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090d16';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-12, 31);
      ctx.quadraticCurveTo(-27, 32 - w1 * 0.7, -40, 40 - w2 * 0.7);
      ctx.lineTo(-37, 46 - w2 * 0.7);
      ctx.quadraticCurveTo(-25, 38 - w1 * 0.7, -12, 35);
      ctx.closePath();
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.stroke();

      // Pierna trasera (postura abierta de luchador)
      const backLegX = -15 - stride * 11;
      const backLegY = 62 + airOffset * 4;
      ctx.beginPath();
      ctx.moveTo(-7, 58);
      ctx.lineTo(backLegX + 6, backLegY + 18);
      ctx.lineTo(backLegX - 5, backLegY + 18);
      ctx.lineTo(-14, 58);
      ctx.closePath();
      ctx.fillStyle = '#f1f5f9';
      ctx.fill();
      ctx.stroke();

      // Bota trasera
      ctx.beginPath();
      ctx.ellipse(backLegX - 2, backLegY + 22, 10, 6.5, -0.15, 0, Math.PI * 2);
      ctx.fillStyle = '#991b1b';
      ctx.fill();
      ctx.stroke();

      // Pierna delantera
      const frontLegX = 9 + stride * 11;
      const frontLegY = 62 - airOffset * 3;
      ctx.beginPath();
      ctx.moveTo(2, 58);
      ctx.lineTo(frontLegX + 6, frontLegY + 18);
      ctx.lineTo(frontLegX - 5, frontLegY + 18);
      ctx.lineTo(-4, 58);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.stroke();

      // Bota delantera
      ctx.beginPath();
      ctx.ellipse(frontLegX + 2, frontLegY + 22, 11, 7, 0.1, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.stroke();

      // Torso en V ancho en hombros y estrecho en cintura
      ctx.beginPath();
      ctx.moveTo(-18 + lean, 36);
      ctx.lineTo(18 + lean, 36);
      ctx.lineTo(12 + lean * 0.7, 61);
      ctx.lineTo(-12 + lean * 0.7, 61);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.stroke();

      // Fajín rojo y hebilla dorada
      ctx.beginPath();
      ctx.roundRect(-13 + lean * 0.7, 54, 26, 7, 3);
      ctx.fillStyle = '#dc2626';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.roundRect(-5 + lean * 0.7, 53, 10, 9, 2);
      ctx.fillStyle = '#facc15';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Cabeza grande expresiva estilo Brawlhalla
      const headX = 1 + lean;
      const headY = 21;
      ctx.beginPath();
      ctx.ellipse(headX, headY, 20, 17, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#fdba74';
      ctx.fill();
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#090d16';
      ctx.stroke();

      // Cabello con picos estilizados hacia atrás y arriba
      ctx.beginPath();
      ctx.moveTo(headX - 18, headY - 4);
      ctx.lineTo(headX - 28, headY - 16);
      ctx.lineTo(headX - 15, headY - 12);
      ctx.lineTo(headX - 16, headY - 25);
      ctx.lineTo(headX - 4, headY - 15);
      ctx.lineTo(headX + 3, headY - 27);
      ctx.lineTo(headX + 9, headY - 15);
      ctx.lineTo(headX + 19, headY - 21);
      ctx.lineTo(headX + 18, headY - 7);
      ctx.quadraticCurveTo(headX, headY - 5, headX - 18, headY - 4);
      ctx.closePath();
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.stroke();

      // Cinta en la frente
      ctx.beginPath();
      ctx.roundRect(headX - 20, headY - 10, 39, 6.5, 3);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Ojos grandes y cejas inclinadas (expresión intensa de combate)
      ctx.beginPath();
      ctx.ellipse(headX + 8, headY + 1, 5, 5.5, 0, 0, Math.PI * 2);
      ctx.ellipse(headX - 4, headY + 1, 4, 4.8, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(headX + 9.5, headY + 1.5, 2.5, 0, Math.PI * 2);
      ctx.arc(headX - 3, headY + 1.5, 2, 0, Math.PI * 2);
      ctx.fillStyle = '#090d16';
      ctx.fill();

      // Cejas inclinadas
      ctx.beginPath();
      ctx.moveTo(headX + 2, headY - 5);
      ctx.lineTo(headX + 14, headY - 2);
      ctx.moveTo(headX - 9, headY - 3);
      ctx.lineTo(headX, headY - 5);
      ctx.lineWidth = 2.8;
      ctx.stroke();

      // Boca determinada
      ctx.beginPath();
      ctx.moveTo(headX + 4, headY + 9);
      ctx.lineTo(headX + 12, headY + 8);
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Brazo y guante ígneo
      ctx.lineWidth = 3;
      if (this.isAttacking) {
        ctx.beginPath();
        ctx.roundRect(10 + lean, 36, 34, 12, 6);
        ctx.fillStyle = '#fdba74';
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(46 + lean, 42, 12, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.stroke();

        // Onda de fuego al frente
        ctx.beginPath();
        ctx.moveTo(56 + lean, 24);
        ctx.quadraticCurveTo(78 + lean, 42, 56 + lean, 60);
        ctx.quadraticCurveTo(64 + lean, 42, 56 + lean, 24);
        ctx.closePath();
        ctx.fillStyle = '#f97316';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#fef08a';
        ctx.stroke();
      } else {
        const armSwing = stride * 5;
        ctx.beginPath();
        ctx.roundRect(6 + lean, 39 - armSwing, 15, 11, 5);
        ctx.fillStyle = '#fdba74';
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(21 + lean, 44 - armSwing, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.stroke();
      }
    });
  }

  drawKage(bob, stride, airOffset) {
    const w1 = Math.sin(this.scarfWave) * 7;
    const w2 = Math.cos(this.scarfWave + 1.3) * 9;
    const lean = this.isAttacking ? 5 : Math.abs(this.vx) > 0.6 ? 3 : 0;

    this.withFighterSpace(bob, () => {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Bufanda larga violeta tipo Brawlhalla
      ctx.beginPath();
      ctx.moveTo(-12, 26);
      ctx.quadraticCurveTo(-34, 14 + w1, -54, 24 + w2);
      ctx.lineTo(-50, 34 + w2);
      ctx.quadraticCurveTo(-32, 25 + w1, -12, 33);
      ctx.closePath();
      ctx.fillStyle = '#8b5cf6';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#090d16';
      ctx.stroke();

      // Pierna trasera
      const backLegX = -15 - stride * 12;
      const backLegY = 62 + airOffset * 4;
      ctx.beginPath();
      ctx.moveTo(-7, 58);
      ctx.lineTo(backLegX + 6, backLegY + 18);
      ctx.lineTo(backLegX - 5, backLegY + 18);
      ctx.lineTo(-14, 58);
      ctx.closePath();
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(backLegX - 2, backLegY + 22, 10, 6.5, -0.15, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.stroke();

      // Pierna delantera
      const frontLegX = 9 + stride * 12;
      const frontLegY = 62 - airOffset * 3;
      ctx.beginPath();
      ctx.moveTo(2, 58);
      ctx.lineTo(frontLegX + 6, frontLegY + 18);
      ctx.lineTo(frontLegX - 5, frontLegY + 18);
      ctx.lineTo(-4, 58);
      ctx.closePath();
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(frontLegX + 2, frontLegY + 22, 11, 7, 0.1, 0, Math.PI * 2);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
      ctx.stroke();

      // Torso con armadura de combate azul y negra
      ctx.beginPath();
      ctx.moveTo(-18 + lean, 36);
      ctx.lineTo(18 + lean, 36);
      ctx.lineTo(12 + lean * 0.7, 61);
      ctx.lineTo(-12 + lean * 0.7, 61);
      ctx.closePath();
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      ctx.stroke();

      // Hombreras / peto azul
      ctx.beginPath();
      ctx.roundRect(-15 + lean, 38, 30, 12, 5);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Cinturón oscuro con broche cian
      ctx.beginPath();
      ctx.roundRect(-13 + lean * 0.7, 54, 26, 7, 3);
      ctx.fillStyle = '#090d16';
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(lean * 0.7, 57.5, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#22d3ee';
      ctx.fill();

      // Cabeza grande con capucha y picos laterales estilo Brawlhalla
      const headX = 1 + lean;
      const headY = 21;
      ctx.beginPath();
      ctx.ellipse(headX, headY, 20, 17, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = '#090d16';
      ctx.stroke();

      // Picos / orejas de capucha
      ctx.beginPath();
      ctx.moveTo(headX - 16, headY - 9);
      ctx.lineTo(headX - 28, headY - 15);
      ctx.lineTo(headX - 19, headY - 1);
      ctx.closePath();
      ctx.fillStyle = '#1d4ed8';
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(headX + 15, headY - 9);
      ctx.lineTo(headX + 25, headY - 14);
      ctx.lineTo(headX + 18, headY - 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Visor / máscara oscura con ojos afilados neón
      ctx.beginPath();
      ctx.roundRect(headX - 8, headY - 5, 25, 13, 6);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Ojos rasgados brillantes
      ctx.beginPath();
      ctx.moveTo(headX + 3, headY);
      ctx.lineTo(headX + 14, headY - 2);
      ctx.lineTo(headX + 12, headY + 4);
      ctx.closePath();
      ctx.fillStyle = '#22d3ee';
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(headX - 5, headY);
      ctx.lineTo(headX + 1, headY - 1);
      ctx.lineTo(headX, headY + 3.5);
      ctx.closePath();
      ctx.fillStyle = '#67e8f9';
      ctx.fill();

      // Brazo y tajo de hoja energética
      ctx.lineWidth = 3;
      if (this.isAttacking) {
        ctx.beginPath();
        ctx.roundRect(10 + lean, 36, 28, 11, 5);
        ctx.fillStyle = '#1e293b';
        ctx.fill();
        ctx.stroke();

        // Hoja plateada + arco de energía cian
        ctx.beginPath();
        ctx.moveTo(36 + lean, 38);
        ctx.lineTo(58 + lean, 22);
        ctx.lineTo(62 + lean, 32);
        ctx.lineTo(40 + lean, 44);
        ctx.closePath();
        ctx.fillStyle = '#e2e8f0';
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(38 + lean, 40, 34, -0.85, 0.85, false);
        ctx.lineWidth = 7;
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.8)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(38 + lean, 40, 34, -0.7, 0.7, false);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      } else {
        const armSwing = stride * 5;
        ctx.beginPath();
        ctx.roundRect(6 + lean, 39 + armSwing, 15, 10, 5);
        ctx.fillStyle = '#1e293b';
        ctx.fill();
        ctx.stroke();

        ctx.beginPath();
        ctx.roundRect(19 + lean, 34 + armSwing, 7, 16, 3);
        ctx.fillStyle = '#cbd5e1';
        ctx.fill();
        ctx.stroke();
      }
    });
  }

  draw() {
    // Sombra bajo los pies
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(this.x + this.width / 2, GROUND_Y + 1, this.width * 0.56, 6.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.48)';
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

    if (this.hurtFlash > 0 && this.hurtFlash % 2 === 0) {
      this.withFighterSpace(bob, () => {
        ctx.beginPath();
        ctx.ellipse(0, 44, 22, 42, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.fill();
      });
    }

    // Nombre arriba
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = '#090d16';
    ctx.strokeText(this.name, this.x + this.width / 2, this.y - 8);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(this.name, this.x + this.width / 2, this.y - 8);
    ctx.restore();
  }
}

const p1 = new Fighter({ name: 'IGNIS', archetype: 'ignis', x: 150, facing: 1 });
const p2 = new Fighter({ name: 'KAGE', archetype: 'kage', x: 600, facing: -1 });

// --- CONTROLES INDEPENDIENTES POR JUGADOR ---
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

function moveSingleFighter(fighter, { allowWasdAndTouch, allowArrows }) {
  if (fighter.knockbackTimer > 0) return;

  fighter.vx = 0;
  const left =
    (allowWasdAndTouch && (keys.touchLeft || keys['KeyA'])) ||
    (allowArrows && keys['ArrowLeft']);
  const right =
    (allowWasdAndTouch && (keys.touchRight || keys['KeyD'])) ||
    (allowArrows && keys['ArrowRight']);
  const jump =
    (allowWasdAndTouch && (keys.touchJump || keys['KeyW'])) ||
    (allowArrows && keys['ArrowUp']);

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
      moveSingleFighter(p1, { allowWasdAndTouch: true, allowArrows: false });
      moveSingleFighter(p2, { allowWasdAndTouch: false, allowArrows: true });
      p1.update();
      p2.update();
      checkAttackHit(p1, p2);
      checkAttackHit(p2, p1);
    } else if (role === 'host') {
      moveSingleFighter(p1, { allowWasdAndTouch: true, allowArrows: true });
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
      moveSingleFighter(p2, { allowWasdAndTouch: true, allowArrows: true });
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
