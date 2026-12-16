const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const GRAVITY = 0.7;
const GROUND_Y = 300;
let gameOver = false;
let timer = 60;
let timerInterval;

// --- MULTIJUGADOR P2P (PeerJS) ---
let peer = new Peer();
let conn = null;
let role = 'local'; // 'local', 'host' (P1), 'guest' (P2)

peer.on('open', (id) => {
  document.getElementById('my-id').textContent = id;
});

document.getElementById('copy-btn').onclick = () => {
  const id = document.getElementById('my-id').textContent;
  navigator.clipboard.writeText(id);
  document.getElementById('copy-btn').textContent = '¡Copiado!';
  setTimeout(() => (document.getElementById('copy-btn').textContent = 'Copiar'), 1500);
};

// Cuando un amigo se conecta a ti (tú eres P1 / Host)
peer.on('connection', (connection) => {
  conn = connection;
  role = 'host';
  setupConnection();
  resetGame();
});

// Cuando tú te conectas a un amigo (tú eres P2 / Guest)
document.getElementById('connect-btn').onclick = () => {
  const targetId = document.getElementById('peer-id-input').value.trim();
  if (!targetId) return;
  conn = peer.connect(targetId);
  role = 'guest';
  setupConnection();
  resetGame();
};

function setupConnection() {
  document.getElementById('status').textContent =
    role === 'host'
      ? '🟢 Conectado como Jugador 1 (Rojo)'
      : '🟢 Conectado como Jugador 2 (Azul)';

  conn.on('data', (data) => {
    if (data.type === 'state' && role === 'guest') {
      // Guest recibe estado autorizado del Host
      applyState(data.state);
    } else if (data.type === 'input' && role === 'host') {
      // Host recibe teclas del Guest
      remoteKeys = data.keys;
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
    this.color = color;
    this.facing = facing; // 1 derecha, -1 izquierda
    this.health = 100;
    this.isAttacking = false;
    this.attackCooldown = false;
  }

  attack() {
    if (this.attackCooldown || gameOver) return;
    this.isAttacking = true;
    this.attackCooldown = true;
    setTimeout(() => (this.isAttacking = false), 150);
    setTimeout(() => (this.attackCooldown = false), 400);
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
    this.x += this.vx;
    this.y += this.vy;

    // Límites de arena
    if (this.x < 10) this.x = 10;
    if (this.x + this.width > canvas.width - 10) this.x = canvas.width - 10 - this.width;

    // Gravedad y suelo
    if (this.y + this.height < GROUND_Y) {
      this.vy += GRAVITY;
    } else {
      this.vy = 0;
      this.y = GROUND_Y - this.height;
    }
  }

  draw() {
    // Cuerpo
    ctx.fillStyle = this.color;
    ctx.fillRect(this.x, this.y, this.width, this.height);

    // Ojos / Visor para ver dirección
    ctx.fillStyle = '#fff';
    const eyeX = this.facing === 1 ? this.x + 28 : this.x + 5;
    ctx.fillRect(eyeX, this.y + 15, 12, 8);

    // Puño / Golpe
    if (this.isAttacking) {
      const box = this.getAttackBox();
      ctx.fillStyle = '#facc15';
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
  }
}

const p1 = new Fighter({ x: 150, color: '#ef4444', facing: 1 });
const p2 = new Fighter({ x: 600, color: '#3b82f6', facing: -1 });

// --- CONTROLES ---
const keys = {};
let remoteKeys = {};

window.addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (role === 'local') {
    if (e.code === 'Space') p1.attack();
    if (e.code === 'Enter') p2.attack();
  } else if (role === 'host' && e.code === 'Space') {
    p1.attack();
  } else if (role === 'guest' && e.code === 'Space') {
    sendInput(true);
  }
});

window.addEventListener('keyup', (e) => {
  keys[e.code] = false;
  if (role === 'guest') sendInput(false);
});

function sendInput(attackPressed) {
  if (!conn || !conn.open) return;
  conn.send({
    type: 'input',
    keys: {
      left: !!keys['KeyA'],
      right: !!keys['KeyD'],
      jump: !!keys['KeyW'],
      attack: attackPressed,
    },
  });
}

function checkHit(attacker, defender) {
  if (!attacker.isAttacking) return;
  const box = attacker.getAttackBox();
  const hit =
    box.x < defender.x + defender.width &&
    box.x + box.width > defender.x &&
    box.y < defender.y + defender.height &&
    box.y + box.height > defender.y;

  if (hit) {
    attacker.isAttacking = false; // Evita doble daño en un mismo golpe
    defender.health = Math.max(0, defender.health - 12);
    defender.vx = attacker.facing * 8; // Empuje
    updateHealthUI();
    if (defender.health <= 0) endGame();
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
}

function resetGame(notifyPeer = true) {
  gameOver = false;
  timer = 60;
  document.getElementById('timer').textContent = timer;
  document.getElementById('overlay').classList.add('hidden');

  p1.x = p1.startX; p1.y = GROUND_Y - p1.height; p1.health = 100; p1.vx = 0; p1.vy = 0;
  p2.x = p2.startX; p2.y = GROUND_Y - p2.height; p2.health = 100; p2.vx = 0; p2.vy = 0;
  updateHealthUI();

  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    if (gameOver) return;
    timer--;
    document.getElementById('timer').textContent = timer;
    if (timer <= 0) endGame();
  }, 1000);

  if (notifyPeer && conn && conn.open) {
    conn.send({ type: 'restart' });
  }
}

document.getElementById('restart-btn').onclick = () => resetGame(true);

function applyState(s) {
  Object.assign(p1, s.p1);
  Object.assign(p2, s.p2);
  timer = s.timer;
  document.getElementById('timer').textContent = timer;
  updateHealthUI();
  if (s.gameOver && !gameOver) endGame();
}

// --- BUCLE PRINCIPAL ---
function loop() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // Suelo decorativo
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

  if (role !== 'guest' && !gameOver) {
    // Movimiento P1
    p1.vx = 0;
    if (keys['KeyA']) { p1.vx = -5; p1.facing = -1; }
    if (keys['KeyD']) { p1.vx = 5; p1.facing = 1; }
    if (keys['KeyW'] && p1.y + p1.height >= GROUND_Y) p1.vy = -14;

    // Movimiento P2 (Local o Remoto)
    p2.vx = 0;
    if (role === 'local') {
      if (keys['ArrowLeft']) { p2.vx = -5; p2.facing = -1; }
      if (keys['ArrowRight']) { p2.vx = 5; p2.facing = 1; }
      if (keys['ArrowUp'] && p2.y + p2.height >= GROUND_Y) p2.vy = -14;
    } else if (role === 'host') {
      if (remoteKeys.left) { p2.vx = -5; p2.facing = -1; }
      if (remoteKeys.right) { p2.vx = 5; p2.facing = 1; }
      if (remoteKeys.jump && p2.y + p2.height >= GROUND_Y) p2.vy = -14;
      if (remoteKeys.attack) { p2.attack(); remoteKeys.attack = false; }
    }

    p1.update();
    p2.update();
    checkHit(p1, p2);
    checkHit(p2, p1);

    // Sincronizar con Guest
    if (role === 'host' && conn && conn.open) {
      conn.send({
        type: 'state',
        state: {
          p1: { x: p1.x, y: p1.y, facing: p1.facing, health: p1.health, isAttacking: p1.isAttacking },
          p2: { x: p2.x, y: p2.y, facing: p2.facing, health: p2.health, isAttacking: p2.isAttacking },
          timer,
          gameOver,
        },
      });
    }
  } else if (role === 'guest') {
    // Enviar movimiento continuo del Guest
    sendInput(false);
  }

  p1.draw();
  p2.draw();
  requestAnimationFrame(loop);
}

resetGame(false);
loop();
