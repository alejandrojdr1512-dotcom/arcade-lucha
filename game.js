const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const GRAVITY = 0.7;
const GROUND_Y = 300;
const DAMAGE_PER_HIT = 12;
const FIXED_ROOM_ID = '123';

let gameOver = false;
let timer = 60;
let timerInterval;
let lastSyncTime = 0;
let rxCount = 0;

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
let role = 'local'; // 'local', 'host' (P1 Rojo), 'guest' (P2 Azul)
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
      statusEl.textContent = 'Sala lista con ID 123. Esperando que el Jugador 2 se una...';
    }
  });

  peer.on('error', (err) => {
    console.warn('Peer error:', err.type);
    if (err.type === 'unavailable-id' && preferredId === FIXED_ROOM_ID) {
      // Si '123' ya está tomado (por ejemplo por la primera pestaña/Host), este cliente toma ID automático para unirse
      initPeer(null);
      statusEl.textContent = 'El ID 123 ya está activo como Host. Escribe 123 y pulsa Unirse.';
    } else {
      statusEl.textContent = '⚠️ Error P2P: ' + err.type;
    }
  });

  // Host: recibe conexión (controla P1 Rojo)
  peer.on('connection', (connection) => {
    if (conn && conn.open) conn.close();
    conn = connection;
    role = 'host';
    rxCount = 0;
    statusEl.textContent = '⏳ Jugador 2 entrando a la sala...';
    setupConnection();
  });
}

// Intentar tomar '123' al cargar (el segundo jugador pasará automáticamente a ID libre para unirse a '123')
initPeer(FIXED_ROOM_ID);

document.getElementById('copy-btn').onclick = () => {
  const id = document.getElementById('my-id').textContent;
  if (!id || id === 'Generando...') return;
  navigator.clipboard.writeText(id);
  document.getElementById('copy-btn').textContent = '¡Copiado!';
  setTimeout(() => (document.getElementById('copy-btn').textContent = 'Copiar'), 1500);
};

// Guest: se une a la sala (controla P2 Azul)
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
      ? '🟢 P1 (Rojo) conectado con P2 (Azul)'
      : '🟢 P2 (Azul) conectado con P1 (Rojo)';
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
        // Host recibe posición y ataque de P2
        p2.x = data.x;
        p2.y = data.y;
        p2.facing = data.facing;
        if (data.attack) {
          p2.attack();
        }
      } else if (role === 'guest') {
        // Guest recibe posición de P1 y las vidas oficiales calculadas por el Host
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
      p2.knockbackTimer = 8;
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

// --- CLASE LUCHADOR ---
class Fighter {
  constructor({ x, color, facing }) {
    this.startX = x;
    this.x = x;
    this.y = GROUND_Y - 90;
    this.width = 45;
    this.height = 90;
    this.vx = 0;
    this.vy = 0;
    this.knockbackTimer = 0;
    this.color = color;
    this.facing = facing;
    this.health = 100;
    this.isAttacking = false;
    this.canDealDamage = false;
    this.attackCooldown = false;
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
    return {
      x: this.facing === 1 ? this.x + this.width : this.x - 55,
      y: this.y + 20,
      width: 55,
      height: 25,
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
    }, 380);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 180);
  }

  update() {
    if (this.knockbackTimer > 0) {
      this.knockbackTimer--;
    }

    this.x += this.vx;
    this.y += this.vy;

    if (this.x < 10) this.x = 10;
    if (this.x + this.width > canvas.width - 10) this.x = canvas.width - 10 - this.width;

    if (this.y + this.height < GROUND_Y) {
      this.vy += GRAVITY;
    } else {
      this.vy = 0;
      this.y = GROUND_Y - this.height;
    }
  }

  draw() {
    ctx.fillStyle = this.color;
    ctx.fillRect(this.x, this.y, this.width, this.height);

    ctx.fillStyle = '#fff';
    const eyeX = this.facing === 1 ? this.x + 28 : this.x + 5;
    ctx.fillRect(eyeX, this.y + 15, 12, 8);

    if (this.isAttacking) {
      const box = this.getAttackBox();
      ctx.fillStyle = '#facc15';
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
  }
}

const p1 = new Fighter({ x: 150, color: '#ef4444', facing: 1 });
const p2 = new Fighter({ x: 600, color: '#3b82f6', facing: -1 });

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

// Evaluado en local o por el Host como árbitro oficial de ambos luchadores
function checkAttackHit(attacker, defender) {
  if (!attacker.canDealDamage || gameOver) return;
  if (boxesOverlap(attacker.getAttackBox(), defender.getBodyBox())) {
    attacker.canDealDamage = false;
    const kb = attacker.facing * 9;
    defender.health = Math.max(0, defender.health - DAMAGE_PER_HIT);
    defender.vx = kb;
    defender.knockbackTimer = 8;
    updateHealthUI();

    if (role === 'host' && conn && conn.open) {
      if (defender === p2) {
        conn.send({ type: 'knockback', vx: kb });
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
  if (p1.health > p2.health) text.textContent = '🏆 ¡Gana Jugador 1 (Rojo)!';
  else if (p2.health > p1.health) text.textContent = '🏆 ¡Gana Jugador 2 (Azul)!';
  else text.textContent = '🤝 ¡Empate!';
  overlay.classList.remove('hidden');

  if (role === 'host' && conn && conn.open) {
    conn.send({ type: 'timer', timer, gameOver: true });
  }
}

function resetGame(notifyPeer = true) {
  gameOver = false;
  timer = 60;
  document.getElementById('timer').textContent = timer;
  document.getElementById('overlay').classList.add('hidden');

  p1.x = p1.startX; p1.y = GROUND_Y - p1.height; p1.health = 100; p1.vx = 0; p1.vy = 0; p1.knockbackTimer = 0;
  p2.x = p2.startX; p2.y = GROUND_Y - p2.height; p2.health = 100; p2.vx = 0; p2.vy = 0; p2.knockbackTimer = 0;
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
    fighter.vx = -5;
    fighter.facing = -1;
  }
  if (right) {
    fighter.vx = 5;
    fighter.facing = 1;
  }
  if (jump && fighter.y + fighter.height >= GROUND_Y) {
    fighter.vy = -14;
  }
}

// --- BUCLE PRINCIPAL ---
function loop(now = 0) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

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
      // Host evalúa tanto el golpe de P1 como el golpe de P2
      checkAttackHit(p1, p2);
      checkAttackHit(p2, p1);

      if (now - lastSyncTime >= 40) {
        lastSyncTime = now;
        sendSync(false);
      }
    } else if (role === 'guest') {
      applyFighterMovement(p2, true);
      p2.update();

      if (now - lastSyncTime >= 40) {
        lastSyncTime = now;
        sendSync(false);
      }
    }
  }

  p1.draw();
  p2.draw();
  requestAnimationFrame(loop);
}

resetGame(false);
requestAnimationFrame(loop);
