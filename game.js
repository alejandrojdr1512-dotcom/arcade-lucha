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
let role = 'local'; // 'local' | 'host' (P1) | 'guest' (P2)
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
      statusEl.textContent = 'Sala lista con ID 123. Esperando Jugador 2...';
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
    statusEl.textContent = '⏳ Jugador 2 entrando a la sala...';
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
      ? '🟢 Conectado como P1 vs P2'
      : '🟢 Conectado como P2 vs P1';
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
      spawnHitParticles(p2.x + p2.width / 2, p2.y + 42, '#fbbf24');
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

// --- LUCHADOR ÚNICO ESTILO BRAWLHALLA (BASADO EN LA IMAGEN) ---
class Fighter {
  constructor({ label, x, facing, tintAlt = false }) {
    this.label = label;
    this.tintAlt = tintAlt; // Pequeño matiz sutil de tono en la cinta/barba solo si ambos son iguales, manteniendo la misma apariencia
    this.startX = x;
    this.x = x;
    this.width = 50;
    this.height = 98;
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
    this.beardWave = 0;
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
    const reach = 74;
    return {
      x: this.facing === 1 ? this.x + this.width - 2 : this.x - reach + 2,
      y: this.y + 38,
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
    }, 185);
    setTimeout(() => {
      this.attackCooldown = false;
    }, 360);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 185);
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

    this.animCycle += 0.23;
    this.beardWave += 0.25 + Math.abs(this.vx) * 0.04;
  }

  drawSword(x, y, angle, scale = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Hoja ancha de espada/daga con filo claro y sombra metálica
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.lineTo(38, -3);
    ctx.lineTo(52, 1);
    ctx.lineTo(38, 6);
    ctx.lineTo(0, 5);
    ctx.closePath();
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = '#090d16';
    ctx.stroke();

    // Filo brillante superior
    ctx.beginPath();
    ctx.moveTo(2, -3);
    ctx.lineTo(37, -1.5);
    ctx.lineTo(48, 1);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();

    // Guarda dorada curvada
    ctx.beginPath();
    ctx.moveTo(-2, -11);
    ctx.quadraticCurveTo(5, 0, -2, 11);
    ctx.lineTo(4, 11);
    ctx.quadraticCurveTo(10, 0, 4, -11);
    ctx.closePath();
    ctx.fillStyle = '#eab308';
    ctx.fill();
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#090d16';
    ctx.stroke();

    // Empuñadura y pomo dorado
    ctx.beginPath();
    ctx.roundRect(-14, -3.5, 13, 7, 2);
    ctx.fillStyle = '#78350f';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(-17, 0, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#facc15';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.restore();
  }

  drawCharacter(bob, stride, airOffset) {
    const cx = Math.round(this.x + this.width / 2);
    const topY = Math.round(this.y + bob);
    const sway = Math.sin(this.beardWave) * 2.5;
    const lean = this.isAttacking ? 5 : Math.abs(this.vx) > 0.6 ? 3 : 0;

    const hairGold = '#d9e07a';
    const hairDark = '#9ba344';
    const bandTeal = this.tintAlt ? '#14b8a6' : '#0ea5a4';
    const furGreen = '#2e9e44';
    const furDark = '#1b6e2d';
    const pantsDark = '#14532d';
    const goldColor = '#f59e0b';
    const skinColor = '#f3b68c';

    ctx.save();
    ctx.translate(cx, topY);
    ctx.scale(this.facing, 1);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Cuernos oscuros traseros y delanteros curvados hacia arriba
    // Cuerno trasero
    ctx.beginPath();
    ctx.moveTo(-12, 10);
    ctx.quadraticCurveTo(-24, -4, -17, -22);
    ctx.lineTo(-11, -19);
    ctx.quadraticCurveTo(-15, -5, -7, 8);
    ctx.closePath();
    ctx.fillStyle = '#27272a';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.strokeStyle = '#090d16';
    ctx.stroke();

    // Pierna trasera con pelaje verde y bota oscura
    const backLegX = -13 - stride * 9;
    const backLegY = 66 + airOffset * 4;
    ctx.beginPath();
    ctx.roundRect(backLegX - 6, 58, 12, backLegY - 54, 4);
    ctx.fillStyle = pantsDark;
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Pelaje en tobillo trasero
    ctx.beginPath();
    ctx.moveTo(backLegX - 8, backLegY + 4);
    ctx.lineTo(backLegX - 4, backLegY - 4);
    ctx.lineTo(backLegX + 2, backLegY + 2);
    ctx.lineTo(backLegX + 8, backLegY - 3);
    ctx.lineTo(backLegX + 9, backLegY + 8);
    ctx.closePath();
    ctx.fillStyle = furDark;
    ctx.fill();
    ctx.stroke();

    // Bota trasera
    ctx.beginPath();
    ctx.ellipse(backLegX - 1, backLegY + 11, 10, 5.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.stroke();

    // Pierna delantera con pelaje verde y bota
    const frontLegX = 9 + stride * 9;
    const frontLegY = 66 - airOffset * 3;
    ctx.beginPath();
    ctx.roundRect(frontLegX - 6, 58, 13, frontLegY - 54, 4);
    ctx.fillStyle = '#166534';
    ctx.fill();
    ctx.stroke();

    // Pelaje frondoso en espinilla/tobillo delantero
    ctx.beginPath();
    ctx.moveTo(frontLegX - 9, frontLegY + 5);
    ctx.lineTo(frontLegX - 5, frontLegY - 5);
    ctx.lineTo(frontLegX + 1, frontLegY + 1);
    ctx.lineTo(frontLegX + 7, frontLegY - 5);
    ctx.lineTo(frontLegX + 10, frontLegY + 8);
    ctx.closePath();
    ctx.fillStyle = furGreen;
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(frontLegX + 1, frontLegY + 11, 11, 5.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.stroke();

    // Torso con piel/pecho parcialmente descubierto y faja verde
    ctx.beginPath();
    ctx.moveTo(-15 + lean, 38);
    ctx.lineTo(15 + lean, 38);
    ctx.lineTo(11 + lean * 0.7, 62);
    ctx.lineTo(-11 + lean * 0.7, 62);
    ctx.closePath();
    ctx.fillStyle = skinColor;
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Chaleco / faja verde cruzada y cintura oscura
    ctx.beginPath();
    ctx.moveTo(-14 + lean, 38);
    ctx.lineTo(2 + lean, 38);
    ctx.lineTo(-4 + lean * 0.7, 56);
    ctx.lineTo(-13 + lean * 0.7, 56);
    ctx.closePath();
    ctx.fillStyle = furGreen;
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.roundRect(-12 + lean * 0.7, 54, 24, 8, 3);
    ctx.fillStyle = pantsDark;
    ctx.fill();
    ctx.stroke();

    // Hombrera verde frondosa
    ctx.beginPath();
    ctx.moveTo(-19 + lean, 37);
    ctx.lineTo(-12 + lean, 28);
    ctx.lineTo(-5 + lean, 35);
    ctx.lineTo(2 + lean, 29);
    ctx.lineTo(5 + lean, 42);
    ctx.lineTo(-16 + lean, 44);
    ctx.closePath();
    ctx.fillStyle = furGreen;
    ctx.fill();
    ctx.stroke();

    // Cabeza grande con barba y bigote frondosos
    const headX = 1 + lean;
    const headY = 23;
    ctx.beginPath();
    ctx.ellipse(headX, headY, 18, 16, 0, 0, Math.PI * 2);
    ctx.fillStyle = skinColor;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.stroke();

    // Oreja lateral
    ctx.beginPath();
    ctx.ellipse(headX - 17, headY + 3, 5, 7, -0.15, 0, Math.PI * 2);
    ctx.fillStyle = skinColor;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Cabello rubio verdoso despeinado arriba y atrás
    ctx.beginPath();
    ctx.moveTo(headX - 18, headY - 4);
    ctx.lineTo(headX - 24, headY - 12);
    ctx.lineTo(headX - 15, headY - 12);
    ctx.lineTo(headX - 13, headY - 21);
    ctx.lineTo(headX - 4, headY - 15);
    ctx.lineTo(headX + 5, headY - 22);
    ctx.lineTo(headX + 12, headY - 14);
    ctx.lineTo(headX + 19, headY - 17);
    ctx.lineTo(headX + 17, headY - 6);
    ctx.closePath();
    ctx.fillStyle = hairGold;
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Cinta / corona turquesa con emblema dorado frontal
    ctx.beginPath();
    ctx.roundRect(headX - 17, headY - 12, 34, 8, 3);
    ctx.fillStyle = bandTeal;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Emblema dorado frontal de la corona
    ctx.beginPath();
    ctx.moveTo(headX - 2, headY - 14);
    ctx.lineTo(headX + 16, headY - 11);
    ctx.lineTo(headX + 12, headY - 2);
    ctx.lineTo(headX + 2, headY - 6);
    ctx.closePath();
    ctx.fillStyle = goldColor;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Cuerno delantero prominente
    ctx.beginPath();
    ctx.moveTo(headX - 5, headY - 10);
    ctx.quadraticCurveTo(headX - 16, headY - 24, headX - 9, headY - 42);
    ctx.lineTo(headX - 3, headY - 39);
    ctx.quadraticCurveTo(headX - 9, headY - 23, headX + 1, headY - 12);
    ctx.closePath();
    ctx.fillStyle = '#3f3f46';
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Ceja y ojo expresivos
    ctx.beginPath();
    ctx.moveTo(headX + 2, headY - 1);
    ctx.lineTo(headX + 14, headY + 1);
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(headX + 8, headY + 3, 4.5, 4.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(headX + 9.5, headY + 3.2, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = '#090d16';
    ctx.fill();

    // Bigote y barba frondosos con coletas atadas con turquesa
    ctx.beginPath();
    ctx.moveTo(headX - 15, headY + 5);
    ctx.quadraticCurveTo(headX + 2, headY + 3, headX + 16, headY + 8 + sway * 0.4);
    ctx.quadraticCurveTo(headX + 14, headY + 15, headX + 4, headY + 12);
    ctx.quadraticCurveTo(headX - 5, headY + 23, headX - 12, headY + 19);
    ctx.quadraticCurveTo(headX - 18, headY + 14, headX - 15, headY + 5);
    ctx.closePath();
    ctx.fillStyle = hairGold;
    ctx.fill();
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Punta de barba con lazo turquesa
    ctx.beginPath();
    ctx.moveTo(headX - 4, headY + 14);
    ctx.lineTo(headX + 2, headY + 23 + sway * 0.5);
    ctx.lineTo(headX - 7, headY + 22 + sway * 0.5);
    ctx.closePath();
    ctx.fillStyle = hairDark;
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.roundRect(headX - 8, headY + 17 + sway * 0.3, 9, 4, 2);
    ctx.fillStyle = bandTeal;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.stroke();

    // Brazo delantero, brazalete dorado, guante verde frondoso y espada
    if (this.isAttacking) {
      // Estocada / tajo amplio con la espada
      this.drawSword(26 + lean, 48, -0.15, 1.15);

      ctx.beginPath();
      ctx.roundRect(8 + lean, 41, 22, 11, 5);
      ctx.fillStyle = skinColor;
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.beginPath();
      ctx.roundRect(17 + lean, 39, 7, 15, 2);
      ctx.fillStyle = goldColor;
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(31 + lean, 46, 11, 0, Math.PI * 2);
      ctx.fillStyle = furGreen;
      ctx.fill();
      ctx.stroke();

      // Arco de estela metálica/dorada al golpear
      ctx.beginPath();
      ctx.arc(34 + lean, 48, 30, -0.65, 0.65, false);
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.75)';
      ctx.stroke();
    } else {
      // Posición de guardia sujetando la espada hacia adelante como en la imagen
      this.drawSword(22 + lean, 54, 0.22, 1.0);

      ctx.beginPath();
      ctx.roundRect(4 + lean, 42, 14, 11, 5);
      ctx.fillStyle = skinColor;
      ctx.fill();
      ctx.lineWidth = 2.8;
      ctx.stroke();

      ctx.beginPath();
      ctx.roundRect(11 + lean, 40, 7, 15, 2);
      ctx.fillStyle = goldColor;
      ctx.fill();
      ctx.stroke();

      // Guante frondoso verde grande
      ctx.beginPath();
      ctx.moveTo(13 + lean, 42);
      ctx.lineTo(25 + lean, 43);
      ctx.lineTo(28 + lean, 53);
      ctx.lineTo(21 + lean, 61);
      ctx.lineTo(13 + lean, 57);
      ctx.closePath();
      ctx.fillStyle = furGreen;
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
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

    this.drawCharacter(bob, stride, airOffset);

    if (this.hurtFlash > 0 && this.hurtFlash % 2 === 0) {
      const cx = Math.round(this.x + this.width / 2);
      const topY = Math.round(this.y + bob);
      ctx.save();
      ctx.translate(cx, topY);
      ctx.beginPath();
      ctx.ellipse(0, 44, 22, 44, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fill();
      ctx.restore();
    }

    // Etiqueta del jugador
    ctx.save();
    ctx.font = 'bold 12px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = '#090d16';
    ctx.strokeText(this.label, this.x + this.width / 2, this.y - 8);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(this.label, this.x + this.width / 2, this.y - 8);
    ctx.restore();
  }
}

const p1 = new Fighter({ label: 'P1', x: 150, facing: 1, tintAlt: false });
const p2 = new Fighter({ label: 'P2', x: 600, facing: -1, tintAlt: true });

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

    spawnHitParticles(defender.x + defender.width / 2, defender.y + 42, '#facc15');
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
  if (p1.health > p2.health) text.textContent = '🏆 ¡Gana Jugador 1!';
  else if (p2.health > p1.health) text.textContent = '🏆 ¡Gana Jugador 2!';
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
      p2.beardWave += 0.25;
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
      p1.beardWave += 0.25;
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
