const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const rooms = {};

function createBot(id) {
  return {
    id, x: 200 + Math.random() * 1600, y: 200 + Math.random() * 1600,
    hp: 100, armor: 0, armorType: 'none', weapon: 'pistol',
    angle: 0, isBot: true, username: 'Bot_' + id.slice(0, 4),
    alive: true, kills: 0
  };
}

io.on('connection', (socket) => {
  socket.on('createRoom', ({ username }) => {
    const roomId = Math.random().toString(36).slice(2, 7).toUpperCase();
    rooms[roomId] = {
      id: roomId, host: socket.id, started: false,
      players: {}, bots: {}, bullets: [], landmines: [], iceWalls: [],
      loot: generateLoot(), stormRadius: 1200, stormX: 1000, stormY: 1000,
      stormInterval: null
    };
    rooms[roomId].players[socket.id] = {
      id: socket.id, username, x: 300 + Math.random() * 400,
      y: 300 + Math.random() * 400, hp: 100, maxHp: 100,
      armor: 0, armorType: 'none', angle: 0, alive: true, kills: 0,
      weapon: 'pistol', inventory: { pistol: true },
      hotbar: ['pistol', null, 'landmine', 'icewall', 'medkit'],
      hotbarSelected: 0, landmines: 2, icewalls: 2, medkits: 2
    };
    socket.join(roomId);
    socket.roomId = roomId;
    socket.emit('roomCreated', { roomId });
    io.to(roomId).emit('roomUpdate', getRoomState(roomId));
  });

  socket.on('joinRoom', ({ username, roomId }) => {
    const room = rooms[roomId];
    if (!room || room.started) { socket.emit('joinError', 'Room not found or already started'); return; }
    room.players[socket.id] = {
      id: socket.id, username, x: 300 + Math.random() * 400,
      y: 300 + Math.random() * 400, hp: 100, maxHp: 100,
      armor: 0, armorType: 'none', angle: 0, alive: true, kills: 0,
      weapon: 'pistol', inventory: { pistol: true },
      hotbar: ['pistol', null, 'landmine', 'icewall', 'medkit'],
      hotbarSelected: 0, landmines: 2, icewalls: 2, medkits: 2
    };
    socket.join(roomId);
    socket.roomId = roomId;
    socket.emit('joinedRoom', { roomId });
    io.to(roomId).emit('roomUpdate', getRoomState(roomId));
  });

  socket.on('startGame', () => {
    const room = rooms[socket.roomId];
    if (!room || room.host !== socket.id) return;
    // Fill with bots if less than 4 players
    while (Object.keys(room.players).length + Object.keys(room.bots).length < 4) {
      const botId = 'bot_' + Math.random().toString(36).slice(2, 6);
      room.bots[botId] = createBot(botId);
    }
    room.started = true;
    // Spread players far apart
    const allPlayers = Object.values(room.players);
    allPlayers.forEach((p, i) => {
      const angle = (i / allPlayers.length) * Math.PI * 2;
      p.x = 1000 + Math.cos(angle) * 800;
      p.y = 1000 + Math.sin(angle) * 800;
    });
    io.to(room.id).emit('gameStart', getRoomState(room.id));
    startStorm(room);
    startBotAI(room);
    startGameLoop(room);
  });

  socket.on('playerUpdate', (data) => {
    const room = rooms[socket.roomId];
    if (!room || !room.players[socket.id]) return;
    const p = room.players[socket.id];
    p.x = data.x; p.y = data.y; p.angle = data.angle;
    p.hotbarSelected = data.hotbarSelected;
  });

  socket.on('shoot', (data) => {
    const room = rooms[socket.roomId];
    if (!room || !room.players[socket.id]) return;
    const p = room.players[socket.id];
    if (!p.alive) return;
    const weaponDamage = { pistol: 20, shotgun: 45, sniper: 80, smg: 12 };
    const speed = data.weapon === 'sniper' ? 14 : data.weapon === 'shotgun' ? 7 : 10;
    if (data.weapon === 'shotgun') {
      for (let i = -2; i <= 2; i++) {
        const a = data.angle + i * 0.12;
        room.bullets.push({ id: Math.random().toString(36).slice(2), x: p.x, y: p.y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, damage: weaponDamage[data.weapon] || 20, owner: socket.id, life: 60 });
      }
    } else {
      room.bullets.push({ id: Math.random().toString(36).slice(2), x: p.x, y: p.y, vx: Math.cos(data.angle) * speed, vy: Math.sin(data.angle) * speed, damage: weaponDamage[data.weapon] || 20, owner: socket.id, life: data.weapon === 'sniper' ? 120 : 70 });
    }
  });

  socket.on('placeLandmine', () => {
    const room = rooms[socket.roomId];
    if (!room) return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.landmines <= 0) return;
    p.landmines--;
    room.landmines.push({ id: Math.random().toString(36).slice(2), x: p.x, y: p.y, owner: socket.id });
  });

  socket.on('placeIceWall', (data) => {
    const room = rooms[socket.roomId];
    if (!room) return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.icewalls <= 0) return;
    p.icewalls--;
    room.iceWalls.push({ id: Math.random().toString(36).slice(2), x: p.x + Math.cos(data.angle) * 40, y: p.y + Math.sin(data.angle) * 40, angle: data.angle, hp: 5 });
  });

  socket.on('usemedkit', () => {
    const room = rooms[socket.roomId];
    if (!room) return;
    const p = room.players[socket.id];
    if (!p || !p.alive || p.medkits <= 0) return;
    p.medkits--;
    p.hp = Math.min(p.maxHp, p.hp + 50);
  });

  socket.on('pickupLoot', ({ lootId }) => {
    const room = rooms[socket.roomId];
    if (!room) return;
    const idx = room.loot.findIndex(l => l.id === lootId);
    if (idx === -1) return;
    const loot = room.loot[idx];
    const p = room.players[socket.id];
    if (!p) return;
    if (loot.type === 'weapon') { p.inventory[loot.weapon] = true; if (!p.hotbar[0]) p.hotbar[0] = loot.weapon; else if (!p.hotbar[1]) p.hotbar[1] = loot.weapon; }
    else if (loot.type === 'armor') { p.armorType = loot.armorType; p.armor = { leather: 25, iron: 50, platinum: 75, diamond: 100 }[loot.armorType] || 0; }
    else if (loot.type === 'medkit') p.medkits = Math.min(5, p.medkits + 1);
    else if (loot.type === 'landmine') p.landmines = Math.min(5, p.landmines + 1);
    else if (loot.type === 'icewall') p.icewalls = Math.min(5, p.icewalls + 1);
    room.loot.splice(idx, 1);
    io.to(room.id).emit('lootPickedUp', lootId);
  });

  socket.on('disconnect', () => {
    const room = rooms[socket.roomId];
    if (!room) return;
    delete room.players[socket.id];
    io.to(room.id).emit('roomUpdate', getRoomState(room.id));
    if (Object.keys(room.players).length === 0) {
      clearInterval(room.stormInterval);
      clearInterval(room.botInterval);
      clearInterval(room.gameLoop);
      delete rooms[room.id];
    }
  });
});

function generateLoot() {
  const loot = [];
  const weapons = ['shotgun', 'sniper', 'smg'];
  const armors = ['leather', 'iron', 'platinum', 'diamond'];
  for (let i = 0; i < 40; i++) {
    const type = Math.random() < 0.3 ? 'weapon' : Math.random() < 0.4 ? 'armor' : Math.random() < 0.5 ? 'medkit' : Math.random() < 0.5 ? 'landmine' : 'icewall';
    loot.push({
      id: 'loot_' + i, type,
      x: 100 + Math.random() * 1800, y: 100 + Math.random() * 1800,
      weapon: type === 'weapon' ? weapons[Math.floor(Math.random() * weapons.length)] : null,
      armorType: type === 'armor' ? armors[Math.floor(Math.random() * armors.length)] : null
    });
  }
  return loot;
}

function startStorm(room) {
  let tick = 0;
  room.stormInterval = setInterval(() => {
    tick++;
    room.stormRadius = Math.max(100, 1200 - tick * 8);
    io.to(room.id).emit('stormUpdate', { radius: room.stormRadius, x: room.stormX, y: room.stormY });
  }, 1000);
}

function startGameLoop(room) {
  room.gameLoop = setInterval(() => {
    // Move bullets
    room.bullets = room.bullets.filter(b => {
      b.x += b.vx; b.y += b.vy; b.life--;
      if (b.life <= 0) return false;
      // Hit players
      for (const pid in room.players) {
        const p = room.players[pid];
        if (!p.alive || pid === b.owner) continue;
        if (Math.hypot(p.x - b.x, p.y - b.y) < 16) {
          const armorAbsorb = p.armor / 100;
          const dmg = b.damage * (1 - armorAbsorb * 0.6);
          p.hp -= dmg;
          if (p.hp <= 0) {
            p.alive = false; p.hp = 0;
            const killer = room.players[b.owner] || room.bots[b.owner];
            if (killer) killer.kills++;
            io.to(room.id).emit('playerDied', { id: pid, killer: b.owner });
          }
          io.to(room.id).emit('playerHit', { id: pid, hp: p.hp });
          return false;
        }
      }
      // Hit bots
      for (const bid in room.bots) {
        const bot = room.bots[bid];
        if (!bot.alive) continue;
        if (Math.hypot(bot.x - b.x, bot.y - b.y) < 14) {
          bot.hp -= b.damage;
          if (bot.hp <= 0) {
            bot.alive = false;
            const killer = room.players[b.owner];
            if (killer) killer.kills++;
            io.to(room.id).emit('botDied', bid);
          }
          return false;
        }
      }
      // Hit ice walls
      for (let i = room.iceWalls.length - 1; i >= 0; i--) {
        const w = room.iceWalls[i];
        if (Math.hypot(w.x - b.x, w.y - b.y) < 25) {
          w.hp--;
          if (w.hp <= 0) room.iceWalls.splice(i, 1);
          return false;
        }
      }
      return true;
    });
    // Landmine check
    for (const pid in room.players) {
      const p = room.players[pid];
      if (!p.alive) continue;
      for (let i = room.landmines.length - 1; i >= 0; i--) {
        const m = room.landmines[i];
        if (m.owner === pid) continue;
        if (Math.hypot(p.x - m.x, p.y - m.y) < 20) {
          p.hp -= 40; p.stunned = Date.now() + 3000;
          if (p.hp <= 0) { p.alive = false; io.to(room.id).emit('playerDied', { id: pid, killer: m.owner }); }
          room.landmines.splice(i, 1);
          io.to(room.id).emit('landmineTriggered', { playerId: pid, mineId: m.id });
        }
      }
    }
    // Storm damage
    for (const pid in room.players) {
      const p = room.players[pid];
      if (!p.alive) continue;
      const dist = Math.hypot(p.x - room.stormX, p.y - room.stormY);
      if (dist > room.stormRadius) { p.hp -= 0.5; if (p.hp <= 0) { p.alive = false; io.to(room.id).emit('playerDied', { id: pid, killer: 'storm' }); } }
    }
    // Check win
    const alivePlayers = Object.values(room.players).filter(p => p.alive);
    const aliveBots = Object.values(room.bots).filter(b => b.alive);
    if (alivePlayers.length + aliveBots.length <= 1) {
      const winner = alivePlayers[0] || aliveBots[0];
      io.to(room.id).emit('gameOver', { winner: winner ? winner.username : 'Nobody' });
      clearInterval(room.gameLoop);
      clearInterval(room.stormInterval);
      clearInterval(room.botInterval);
    }
    io.to(room.id).emit('gameState', {
      players: room.players, bots: room.bots,
      bullets: room.bullets, landmines: room.landmines,
      iceWalls: room.iceWalls, loot: room.loot
    });
  }, 50);
}

function startBotAI(room) {
  room.botInterval = setInterval(() => {
    for (const bid in room.bots) {
      const bot = room.bots[bid];
      if (!bot.alive) continue;
      const targets = Object.values(room.players).filter(p => p.alive);
      if (targets.length === 0) continue;
      const target = targets[Math.floor(Math.random() * targets.length)];
      const ang = Math.atan2(target.y - bot.y, target.x - bot.x);
      bot.angle = ang;
      bot.x += Math.cos(ang) * 1.5;
      bot.y += Math.sin(ang) * 1.5;
      bot.x = Math.max(50, Math.min(1950, bot.x));
      bot.y = Math.max(50, Math.min(1950, bot.y));
      const dist = Math.hypot(target.x - bot.x, target.y - bot.y);
      if (dist < 400 && Math.random() < 0.15) {
        room.bullets.push({ id: Math.random().toString(36).slice(2), x: bot.x, y: bot.y, vx: Math.cos(ang) * 10, vy: Math.sin(ang) * 10, damage: 20, owner: bid, life: 70 });
      }
    }
  }, 100);
}

function getRoomState(roomId) {
  const room = rooms[roomId];
  if (!room) return null;
  return { id: room.id, players: room.players, bots: room.bots, started: room.started, loot: room.loot, landmines: room.landmines, iceWalls: room.iceWalls };
}

app.get('/', (req, res) => res.send('Akei Payday Battle Royale Server'));
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Server running on port ' + PORT));
