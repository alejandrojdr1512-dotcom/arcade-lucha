const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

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

// --- MOTOR DE SPRITES PIXEL ART (Matriz 12x16 escalada x6 = 72x96px) ---
// Paletas por personaje
const PALETTES = {
  ignis: {
    '.': null,
    'O': '#18181b', // Contorno oscuro
    'S': '#fdba74', // Piel
    'H': '#27272a', // Cabello puntiagudo
    'B': '#ef4444', // Cinta roja
    'G': '#f8fafc', // Gi blanco
    'R': '#b91c1c', // Detalle carmesí / cinturón
    'Y': '#facc15', // Guantes / aura dorada
    'E': '#ffffff', // Ojos
  },
  kage: {
    '.': null,
    'O': '#09090b', // Contorno negro
    'N': '#1e293b', // Traje ninja oscuro
    'B': '#2563eb', // Capucha / armadura azul
    'C': '#22d3ee', // Visor neón cian / filo katana
    'S': '#e2e8f0', // Metal / empuñadura
    'P': '#7c3aed', // Bufanda violeta
    'E': '#38bdf8', // Brillo visor
  },
};

// Matrices 12x16 mirando a la derecha
const SPRITES = {
  ignis: {
    idle: [
      '....HHHH....',
      '...HHHHHH...',
      '..BBBBBBBB..',
      '..SSSSSSSS..',
      '..SSOEOESS..',
      '...SSSSSS...',
      '..GGGGGGGG..',
      '.YGGGGGGGGY.',
      '.YGRRRRRRGY.',
      '..GGGGGGGG..',
      '..GGGGGGGG..',
      '...GG..GG...',
      '...GG..GG...',
      '...SS..SS...',
      '..RRR..RRR..',
      '............',
    ],
    walk1: [
      '....HHHH....',
      '...HHHHHH...',
      '..BBBBBBBB..',
      '..SSSSSSSS..',
      '..SSOEOESS..',
      '...SSSSSS...',
      '..GGGGGGGG..',
      '.YGGGGGGGGY.',
      '..GRRRRRRG..',
      '..GGGGGGGG..',
      '..GGGGGGGG..',
      '..GG....GG..',
      '.GG......GG.',
      '.SS......SS.',
      'RRR......RRR',
      '............',
    ],
    walk2: [
      '....HHHH....',
      '...HHHHHH...',
      '..BBBBBBBB..',
      '..SSSSSSSS..',
      '..SSOEOESS..',
      '...SSSSSS...',
      '..GGGGGGGG..',
      '..GGGGGGGG..',
      '.YGRRRRRRGY.',
      '..GGGGGGGG..',
      '..GGGGGGGG..',
      '....GGGG....',
      '...GG..GG...',
      '...SS..SS...',
      '..RRR..RRR..',
      '............',
    ],
    attack: [
      '....HHHH....',
      '...HHHHHH...',
      '..BBBBBBBB..',
      '..SSSSSSSS..',
      '..SSOEOESS..',
      '...SSSSSS...',
      '.GGGGGGGG...',
      'YGGGGGGGGYYY',
      '.GRRRRRRGYYY',
      '.GGGGGGGG...',
      '..GGGGGGG...',
      '..GG...GG...',
      '.GG.....GG..',
      '.SS.....SS..',
      'RRR.....RRR.',
      '............',
    ],
  },
  kage: {
    idle: [
      '....BBBB....',
      '...BBBBBB...',
      '..BBBBBBBB..',
      '..BOCCCCOB..',
      '..BCCCCCCB..',
      '...PPPPPP...',
      '..PPPPPPPP..',
      '.SNNNNNNNNS.',
      '.SNBBBBBBNS.',
      '..NNNNNNNN..',
      '..NNNNNNNN..',
      '...NN..NN...',
      '...NN..NN...',
      '...BB..BB...',
      '..OO....OO..',
      '............',
    ],
    walk1: [
      '....BBBB....',
      '...BBBBBB...',
      '..BBBBBBBB..',
      '..BOCCCCOB..',
      '..BCCCCCCB..',
      '...PPPPPP...',
      '..PPPPPPPP..',
      '.SNNNNNNNNS.',
      '..NBBBBBBNS.',
      '..NNNNNNNN..',
      '..NNNNNNNN..',
      '..NN....NN..',
      '.NN......NN.',
      '.BB......BB.',
      'OO........OO',
      '............',
    ],
    walk2: [
      '....BBBB....',
      '...BBBBBB...',
      '..BBBBBBBB..',
      '..BOCCCCOB..',
      '..BCCCCCCB..',
      '...PPPPPP...',
      '..PPPPPPPP..',
      '..NNNNNNNN..',
      '.SNNNNNNNNS.',
      '..NNNNNNNN..',
      '..NNNNNNNN..',
      '....NNNN....',
      '...NN..NN...',
      '...BB..BB...',
      '..OO....OO..',
      '............',
    ],
    attack: [
      '....BBBB....',
      '...BBBBBB...',
      '..BBBBBBBB..',
      '..BOCCCCOB..',
      '..BCCCCCCB..',
      '...PPPPPP...',
      '.PPPPPPPP...',
      'SNNNNNNNNCCC',
      '.NBBBBBBNSCC',
      '.NNNNNNNN...',
      '..NNNNNNN...',
      '..NN...NN...',
      '.NN.....NN..',
      '.BB.....BB..',
      'OO.......OO.',
      '............',
    ],
  },
};

function drawPixelMatrix(matrix, palette, x, y, pixelSize, facing) {
  const cols = matrix[0].length;
  for (let row = 0; row < matrix.length; row++) {
    const line = matrix[row];
    for (let col = 0; col < cols; col++) {
      const ch = line[col];
      const color = palette[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      const drawCol = facing === 1 ? col : cols - 1 - col;
      ctx.fillRect(
        Math.round(x + drawCol * pixelSize),
        Math.round(y + row * pixelSize),
        pixelSize,
        pixelSize
      );
    }
  }
}

// --- CLASE LUCHADOR ---
class Fighter {
  constructor({ name, spriteKey, x, facing }) {
    this.name = name;
    this.spriteKey = spriteKey;
    this.startX = x;
    this.x = x;
    this.width = 48;  // Hitbox corporal
    this.height = 96; // 16 filas * 6px
    this.y = GROUND_Y - this.height;
    this.vx = 0;
    this.vy = 0;
    this.knockbackTimer = 0;
    this.facing = facing;
    this.health = 100;
    this.isAttacking = false;
    this.canDealDamage = false;
    this.attackCooldown = false;
    this.animFrame = 0;
    this.animTick = 0;
    this.hurtFlash = 0;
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
      x: this.facing === 1 ? this.x + this.width - 4 : this.x - 58,
      y: this.y + 24,
      width: 62,
      height: 30,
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

    // Avanzar ciclo de animación
    this.animTick++;
    if (this.animTick >= 8) {
      this.animTick = 0;
      this.animFrame = (this.animFrame + 1) % 2;
    }
  }

  draw() {
    // Sombra pixelada en el suelo
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillRect(Math.round(this.x + 4), GROUND_Y - 3, this.width - 8, 6);

    // Selección de pose según estado
    const set = SPRITES[this.spriteKey];
    let pose = set.idle;
    if (this.isAttacking) {
      pose = set.attack;
    } else if (this.y + this.height < GROUND_Y) {
      pose = set.walk1; // Pose dinámica en el aire
    } else if (Math.abs(this.vx) > 0.5) {
      pose = this.animFrame === 0 ? set.walk1 : set.walk2;
    }

    // Centramos el sprite de 72px (12*6) sobre la hitbox de 48px
    const spriteX = this.x - 12;
    const bobY = !this.isAttacking && Math.abs(this.vx) < 0.5 && this.animFrame === 1 ? 2 : 0;
    drawPixelMatrix(pose, PALETTES[this.spriteKey], spriteX, this.y + bobY, 6, this.facing);

    // Destello blanco breve al recibir golpe
    if (this.hurtFlash > 0 && this.hurtFlash % 2 === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.fillRect(this.x, this.y, this.width, this.height);
    }

    // Efecto pixel art del golpe (ráfaga de fuego para Ignis / corte neón para Kage)
    if (this.isAttacking) {
      const box = this.getAttackBox();
      if (this.spriteKey === 'ignis') {
        ctx.fillStyle = '#f97316';
        ctx.fillRect(box.x, box.y + 4, box.width - 8, box.height - 8);
        ctx.fillStyle = '#facc15';
        const tipX = this.facing === 1 ? box.x + 12 : box.x;
        ctx.fillRect(tipX, box.y + 8, box.width - 12, box.height - 16);
      } else {
        ctx.fillStyle = '#22d3ee';
        ctx.fillRect(box.x, box.y + 10, box.width, 8);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillRect(box.x + 6, box.y + 12, box.width - 12, 4);
      }
    }

    // Etiqueta del personaje arriba
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(this.name, this.x + this.width / 2, this.y - 6);
  }
}

const p1 = new Fighter({ name: 'IGNIS', spriteKey: 'ignis', x: 150, facing: 1 });
const p2 = new Fighter({ name: 'KAGE', spriteKey: 'kage', x: 600, facing: -1 });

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
    const kb = attacker.facing * 9;
    defender.health = Math.max(0, defender.health - DAMAGE_PER_HIT);
    defender.vx = kb;
    defender.knockbackTimer = 8;
    defender.hurtFlash = 8;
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

function drawArenaFloor() {
  // Suelo pixelado con bloques estilo dojo nocturno
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, GROUND_Y, canvas.width, canvas.height - GROUND_Y);

  ctx.fillStyle = '#334155';
  ctx.fillRect(0, GROUND_Y, canvas.width, 6);

  ctx.fillStyle = '#1e293b';
  for (let x = 0; x < canvas.width; x += 32) {
    ctx.fillRect(x + 2, GROUND_Y + 10, 28, 12);
    ctx.fillRect(x + 14, GROUND_Y + 26, 28, 12);
  }
}

// --- BUCLE PRINCIPAL ---
function loop(now = 0) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawArenaFloor();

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
      // Actualizar ciclo de animación de P2 según movimiento recibido
      p2.animTick++;
      if (p2.animTick >= 8) { p2.animTick = 0; p2.animFrame = (p2.animFrame + 1) % 2; }
      p2.vx *= 0.6;

      checkAttackHit(p1, p2);
      checkAttackHit(p2, p1);

      if (now - lastSyncTime >= 40) {
        lastSyncTime = now;
        sendSync(false);
      }
    } else if (role === 'guest') {
      applyFighterMovement(p2, true);
      p2.update();
      p1.animTick++;
      if (p1.animTick >= 8) { p1.animTick = 0; p1.animFrame = (p1.animFrame + 1) % 2; }
      p1.vx *= 0.6;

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
