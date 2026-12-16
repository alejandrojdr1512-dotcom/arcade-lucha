const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const GRAVITY = 0.7;
const GROUND_Y = 300;
const DAMAGE_PER_HIT = 12;
let gameOver = false;
let timer = 60;
let timerInterval;

// --- MULTIJUGADOR P2P (PeerJS) ---
let peer = new Peer();
let conn = null;
let role = 'local'; // 'local', 'host' (controla P1), 'guest' (controla P2)

const statusEl = document.getElementById('status');

peer.on('open', (id) => {
  document.getElementById('my-id').textContent = id;
});

peer.on('error', (err) => {
  console.error('Peer error:', err);
  statusEl.textContent = '⚠️ Error de conexión P2P. Revisa tu red o recarga la página.';
});

document.getElementById('copy-btn').onclick = () => {
  const id = document.getElementById('my-id').textContent;
  if (!id || id === 'Generando...') return;
  navigator.clipboard.writeText(id);
  document.getElementById('copy-btn').textContent = '¡Copiado!';
  setTimeout(() => (document.getElementById('copy-btn').textContent = 'Copiar'), 1500);
};

// Cuando un amigo se conecta a ti (tú eres Host -> controlas P1 Rojo)
peer.on('connection', (connection) => {
  conn = connection;
  role = 'host';
  statusEl.textContent = '⏳ Estableciendo enlace con Jugador 2...';
  setupConnection();
});

// Cuando tú te conectas a un amigo (tú eres Guest -> controlas P2 Azul)
document.getElementById('connect-btn').onclick = () => {
  const targetId = document.getElementById('peer-id-input').value.trim();
  if (!targetId) return;
  role = 'guest';
  statusEl.textContent = '⏳ Conectando a la sala...';
  conn = peer.connect(targetId, { reliable: true });
  setupConnection();
};

function setupConnection() {
  conn.on('open', () => {
    statusEl.textContent =
      role === 'host'
        ? '🟢 Conectado — Tú eres Jugador 1 (Rojo)'
        : '🟢 Conectado — Tú eres Jugador 2 (Azul)';
    if (role === 'host') {
      resetGame(true);
    }
  });

  conn.on('close', () => {
    role = 'local';
    statusEl.textContent = '🔴 Rival desconectado. Volviste a modo local.';
  });

  conn.on('error', (err) => {
    console.error('Conn error:', err);
    statusEl.textContent = '⚠️ Falló el enlace directo entre dispositivos.';
  });

  conn.on('data', (data) => {
    if (!data) return;

    if (data.type === 'sync') {
      const remote = role === 'host' ? p2 : p1;
      remote.x = data.fighter.x;
      remote.y = data.fighter.y;
      remote.facing = data.fighter.facing;
      if (data.fighter.attackTriggered) {
        remote.forceAttackVisual();
      }
    } else if (data.type === 'hit') {
      // El rival reporta que su golpe conectó con tu luchador
      const me = getControlledFighter();
      applyDamage(me, data.damage, data.knockbackVx, false);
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

  attack() {
    if (this.attackCooldown || gameOver) return false;
    this.isAttacking = true;
    this.canDealDamage = true;
    this.attackCooldown = true;
    setTimeout(() => {
      this.isAttacking = false;
      this.canDealDamage = false;
    }, 160);
    setTimeout(() => {
      this.attackCooldown = false;
    }, 380);
    return true;
  }

  forceAttackVisual() {
    this.isAttacking = true;
    setTimeout(() => {
      this.isAttacking = false;
    }, 160);
  }

  getAttackBox() {
    return {
      x: this.facing === 1 ? this.x + this.width : this.x - 55,
      y: this.y + 20,
      width: 55,
      height: 25,
    };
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
  if (role === 'guest') return p2;
  return p1;
}

function handleAttackInput() {
  const me = getControlledFighter();
  const started = me.attack();
  if (started && (role === 'host' || role === 'guest')) {
    sendMyState(true);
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

function sendMyState(attackTriggered = false) {
  if (!conn || !conn.open) return;
  const me = getControlledFighter();
  conn.send({
    type: 'sync',
    fighter: {
      x: me.x,
      y: me.y,
      facing: me.facing,
      attackTriggered,
    },
  });
}

function applyDamage(defender, amount, knockbackVx, notifyRemoteIfOnline = true) {
  defender.health = Math.max(0, defender.health - amount);
  defender.vx = knockbackVx;
  defender.knockbackTimer = 8;
  updateHealthUI();

  if (notifyRemoteIfOnline && (role === 'host' || role === 'guest') && conn && conn.open) {
    conn.send({
      type: 'hit',
      damage: amount,
      knockbackVx,
    });
  }

  if (defender.health <= 0) {
    endGame();
  }
}

function checkHit(attacker, defender) {
  if (!attacker.canDealDamage || gameOver) return;
  const box = attacker.getAttackBox();
  const hit =
    box.x < defender.x + defender.width &&
    box.x + box.width > defender.x &&
    box.y < defender.y + defender.height &&
    box.y + box.height > defender.y;

  if (hit) {
    attacker.canDealDamage = false;
    const isRemoteDefender =
      (role === 'host' && defender === p2) || (role === 'guest' && defender === p1);
    applyDamage(defender, DAMAGE_PER_HIT, attacker.facing * 9, isRemoteDefender);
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
function loop() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

  if (!gameOver) {
    if (role === 'local') {
      applyFighterMovement(p1, false);
      applyFighterMovement(p2, true);
      p1.update();
      p2.update();
      checkHit(p1, p2);
      checkHit(p2, p1);
    } else if (role === 'host') {
      applyFighterMovement(p1, false);
      p1.update();
      p2.update();
      checkHit(p1, p2);
      sendMyState(false);
    } else if (role === 'guest') {
      applyFighterMovement(p2, true);
      p2.update();
      p1.update();
      checkHit(p2, p1);
      sendMyState(false);
    }
  }

  p1.draw();
  p2.draw();
  requestAnimationFrame(loop);
}

resetGame(false);
loop();
