// Virtual DJ club server: serves the web page and relays avatar positions,
// dances and emotes between everyone in the club over WebSockets.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { loadEmotes } = require('./emotes');

const PORT = Number(process.env.PORT) || 3000;
const TWITCH_CLIENT_ID = process.env.TWITCH_CLIENT_ID || '';
const TWITCH_CHANNEL = (process.env.TWITCH_CHANNEL || 'we_love_super').toLowerCase();
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 100;
// The club's own copy of the stream (an HLS address from the media server). Empty = Twitch overlay only.
const STREAM_URL = process.env.STREAM_URL || '';
// Anyone can join as a guest (no Twitch login). Set ALLOW_GUESTS=false to require Twitch.
const ALLOW_GUESTS = process.env.ALLOW_GUESTS ? process.env.ALLOW_GUESTS === 'true' : true; // on unless set to false

const TICK_MS = 100; // how often positions are sent out (10 times a second)
const ROOM = { minX: -20, maxX: 20, minZ: -9, maxZ: 21 }; // walkable floor
const STAGE = { minX: -5, maxX: 5, minZ: -9, maxZ: -5 }; // the DJ and invited guests only
const VIP = { minX: 3, maxX: 13.5, minZ: -15.5, maxZ: -10.8 }; // green room behind the back wall
const DOOR = { minX: 7.4, maxX: 8.6, minZ: -11, maxZ: -8.9 }; // doorway from the club into the green room
const DANCES = ['none', 'bounce', 'spin', 'sway', 'jump'];
const EMOTES = ['🔥', '❤️', '🙌', '😂', '🎉', '💯', '👏', '🕺'];
const LOOKS = ['rainbow', 'crossfire', 'sweep', 'sky', 'wash', 'tunnel', 'scanner', 'grid', 'blackout'];
const COLOR_MODES = ['single', 'alternate', 'rainbow', 'chase'];
const BEAM_SHAPES = ['off', 'down', 'fan', 'pyramid', 'sunburst', 'chase', 'circle', 'wave', 'random'];

// The light show everyone sees. The DJ (and anyone the DJ makes a light operator) changes it.
const lights = {
  look: 'rainbow', color: '#ff2bd6', strobe: false, speed: 1,
  beams: 'fan', beamColor: '#ffffff', // the beam lights and rings have their own shape and color
  bpm: 124, beatAt: Date.now(), // when beat 0 happened, so everyone's lights pulse together
  drop: 0, // time the last drop started
  track: '', // "now playing" text
  color2: '#29e7ff', colorMode: 'single', // second color for alternate / chase
  auto: false, // auto pilot: looks and beam shapes change on their own
  tilt: 0, // beam tilt, -1 (toward the stage) .. 1 (toward the back)
  master: 1, haze: 0.5, // overall brightness and how thick the haze is
  blinder: 0, buildup: 0, confetti: 0, // when each effect button was last pressed
  scenes: [null, null, null, null, null, null, null, null], // saved looks
};
const HEX = /^#[0-9a-f]{6}$/i;
const SCENE_KEYS = ['look', 'color', 'color2', 'colorMode', 'strobe', 'speed', 'beams', 'beamColor', 'auto', 'tilt', 'master', 'haze'];
const unit = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const PUBLIC_DIR = path.join(__dirname, 'public');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/config.json') {
    return sendJson(res, {
      clientId: TWITCH_CLIENT_ID,
      channel: TWITCH_CHANNEL,
      streamUrl: STREAM_URL,
      allowGuests: ALLOW_GUESTS,
      maxPlayers: MAX_PLAYERS,
      dances: DANCES,
      emotes: EMOTES,
      room: ROOM,
      stage: STAGE,
      vip: VIP,
      door: DOOR,
    });
  }
  if (url.pathname === '/emotes.json') return sendJson(res, { emotes: extEmotes });
  if (url.pathname === '/health') return sendJson(res, { ok: true, players: players.size });

  const file = path.normalize(path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(PUBLIC_DIR)) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

function sendJson(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function notFound(res) {
  res.writeHead(404);
  res.end('Not found');
}

// ---- Twitch login check ----
// The browser logs in with Twitch and sends us its token. We ask Twitch who it
// belongs to, so nobody can pretend to be someone else (or pretend to be the DJ).
const tokenCache = new Map(); // token -> { login, name, expires }
async function whoIs(token) {
  const cached = tokenCache.get(token);
  if (cached && cached.expires > Date.now()) return cached;
  const v = await fetch('https://id.twitch.tv/oauth2/validate', {
    headers: { Authorization: `OAuth ${token}` },
  });
  if (!v.ok) return null;
  const info = await v.json();
  if (info.client_id !== TWITCH_CLIENT_ID || !info.login) return null;
  let name = info.login;
  try {
    const u = await fetch(`https://api.twitch.tv/helix/users?id=${info.user_id}`, {
      headers: { Authorization: `Bearer ${token}`, 'Client-Id': TWITCH_CLIENT_ID },
    });
    if (u.ok) name = (await u.json()).data?.[0]?.display_name || name;
  } catch {}
  const who = { login: info.login, name, expires: Date.now() + 10 * 60 * 1000 };
  tokenCache.set(token, who);
  return who;
}

// ---- 7TV / FrankerFaceZ / BetterTTV emotes for the channel ----
let extEmotes = [];
let extNames = new Set();
async function refreshEmotes() {
  try {
    const r = process.env.TEST_EMOTES_JSON
      ? { list: JSON.parse(fs.readFileSync(process.env.TEST_EMOTES_JSON, 'utf8')), counts: {} } // testing only
      : await loadEmotes(TWITCH_CHANNEL, process.env.TWITCH_CHANNEL_ID);
    if (r.list.length || !extEmotes.length) { // a failed refresh keeps the emotes we already have
      extEmotes = r.list;
      extNames = new Set(r.list.map((e) => e.n));
    }
    console.log(`Emotes loaded: ${extEmotes.length} (channel ${r.counts.channel ?? '?'}, global ${r.counts.global ?? '?'})`);
  } catch (err) {
    console.log('Could not load 7TV/FFZ/BTTV emotes:', err.message);
  }
}
refreshEmotes();
setInterval(refreshEmotes, 30 * 60 * 1000);

// ---- Club state ----
const players = new Map(); // id -> player
let nextId = 1;
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);

// Same rules as canStand() in public/club.js.
const inBox = (b, x, z) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
function canStand(x, z, p) {
  const inMain = inBox(ROOM, x, z);
  if (inMain && x > STAGE.minX - 0.5 && x < STAGE.maxX + 0.5 && z < STAGE.maxZ + 0.5) return p.stage;
  if (inMain) return true;
  if (inBox(DOOR, x, z) || inBox(VIP, x, z)) return p.vip;
  return false;
}

function publicInfo(p) {
  return { id: p.id, name: p.name, isDj: p.isDj, stage: p.stage, vip: p.vip, lights: p.lights, x: p.x, z: p.z, ry: p.ry, dance: p.dance };
}

function broadcast(msg, except) {
  const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
  for (const p of players.values()) {
    if (p !== except && p.ws.readyState === 1) p.ws.send(data);
  }
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4 * 1024 });

wss.on('connection', (ws) => {
  let player = null;
  let msgCount = 0;
  const rateTimer = setInterval(() => (msgCount = 0), 1000);
  const helloTimeout = setTimeout(() => !player && ws.close(4000, 'No hello'), 10000);

  ws.on('message', async (raw) => {
    if (++msgCount > 40) return; // ignore spam (normal clients send ~10/second)
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.t === 'hello' && !player && !ws._joining) {
      ws._joining = true;
      if (players.size >= MAX_PLAYERS) return ws.close(4001, 'The club is full right now');

      let login, name, testDj = false;
      if (typeof m.token === 'string' && TWITCH_CLIENT_ID) {
        const who = await whoIs(m.token).catch(() => null);
        if (!who) return ws.close(4002, 'Twitch login expired, please log in again');
        ({ login, name } = who);
      } else if (ALLOW_GUESTS) {
        name = String(m.guestName || '').replace(/[^\w ]/g, '').trim().slice(0, 20) || 'Guest';
        // Testing only: lets a guest stand behind the booth when TEST_DJ_NAME is set.
        testDj = !!process.env.TEST_DJ_NAME && name.toLowerCase() === process.env.TEST_DJ_NAME.toLowerCase();
        name += '#' + Math.floor(Math.random() * 900 + 100);
        login = null;
      } else {
        return ws.close(4003, 'Please log in with Twitch');
      }
      if (ws.readyState !== 1) return;
      if (players.size >= MAX_PLAYERS) return ws.close(4001, 'The club is full right now');

      // One avatar per Twitch account: a new tab replaces the old one.
      if (login) {
        for (const other of players.values()) if (other.login === login) other.ws.close(4004, 'You joined from another tab');
      }

      const isDj = testDj || (!!login && login === TWITCH_CHANNEL);
      player = {
        id: nextId++, ws, login, name, isDj,
        stage: isDj, vip: isDj, lights: isDj,
        x: isDj ? 0 : (Math.random() - 0.5) * 16,
        z: isDj ? -7 : 4 + Math.random() * 7,
        ry: isDj ? 0 : Math.PI, dance: 'none', moved: true,
      };
      players.set(player.id, player);
      clearTimeout(helloTimeout);
      ws.send(JSON.stringify({ t: 'welcome', now: Date.now(), lights, you: publicInfo(player), players: [...players.values()].map(publicInfo) }));
      broadcast({ t: 'join', p: publicInfo(player) }, player);
      return;
    }
    if (!player) return;

    if (m.t === 'move') {
      // Trust the browser's position, but only where this person is allowed to stand.
      const x = num(m.x, player.x), z = num(m.z, player.z);
      if (Math.hypot(x - player.x, z - player.z) > 3) return; // no teleporting
      if (canStand(x, z, player)) { player.x = x; player.z = z; }
      else if (canStand(x, player.z, player)) player.x = x;
      else if (canStand(player.x, z, player)) player.z = z;
      player.ry = num(m.ry, player.ry);
      player.moved = true;
    } else if (m.t === 'dance' && DANCES.includes(m.d)) {
      player.dance = m.d;
      broadcast({ t: 'dance', id: player.id, d: m.d });
    } else if (m.t === 'emote' && typeof m.e === 'string' && (EMOTES.includes(m.e) || extNames.has(m.e))) {
      const now = Date.now();
      if (now - (player.lastEmote || 0) < 300) return;
      player.lastEmote = now;
      broadcast({ t: 'emote', id: player.id, e: m.e });
    } else if (m.t === 'lights' && player.lights) {
      // Light console. Only fields that make sense are taken; everyone gets the new state.
      const now = Date.now();
      if (now - (player.lastLights || 0) < 80) return;
      player.lastLights = now;
      if (LOOKS.includes(m.look)) lights.look = m.look;
      if (typeof m.color === 'string' && HEX.test(m.color)) lights.color = m.color.toLowerCase();
      if (typeof m.strobe === 'boolean') lights.strobe = m.strobe;
      if (BEAM_SHAPES.includes(m.beams)) lights.beams = m.beams;
      if (typeof m.beamColor === 'string' && HEX.test(m.beamColor)) lights.beamColor = m.beamColor.toLowerCase();
      if ([0.5, 1, 2].includes(m.speed)) lights.speed = m.speed;
      if (Number.isFinite(m.bpm) && m.bpm >= 60 && m.bpm <= 200) {
        const bpm = Math.round(m.bpm * 10) / 10;
        // Keep the lights mid-beat where they are when only the tempo changes, so nothing jumps.
        const into = (((now - lights.beatAt) / 60000) * lights.bpm) % 1;
        lights.beatAt = m.beat ? now : now - (into * 60000) / bpm; // a "tap" means a beat lands right now
        lights.bpm = bpm;
      }
      if (m.drop) lights.drop = now;
      if (typeof m.color2 === 'string' && HEX.test(m.color2)) lights.color2 = m.color2.toLowerCase();
      if (COLOR_MODES.includes(m.colorMode)) lights.colorMode = m.colorMode;
      if (typeof m.auto === 'boolean') lights.auto = m.auto;
      if (unit(m.tilt, -1, 1)) lights.tilt = Math.round(m.tilt * 100) / 100;
      if (unit(m.master, 0, 1)) lights.master = Math.round(m.master * 100) / 100;
      if (unit(m.haze, 0, 1)) lights.haze = Math.round(m.haze * 100) / 100;
      if (m.blinder) lights.blinder = now;
      if (m.confetti) lights.confetti = now;
      if (m.buildup) {
        // 8 beats of rising strobe, then the drop fires by itself.
        lights.buildup = now;
        lights.drop = now + (8 * 60000) / lights.bpm;
      }
      if (Number.isInteger(m.saveScene) && m.saveScene >= 0 && m.saveScene < 8) {
        lights.scenes[m.saveScene] = Object.fromEntries(SCENE_KEYS.map((k) => [k, lights[k]]));
      }
      if (Number.isInteger(m.recallScene) && lights.scenes[m.recallScene]) Object.assign(lights, lights.scenes[m.recallScene]);
      if (typeof m.track === 'string') lights.track = m.track.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
      broadcast({ t: 'lights', now, lights });
    } else if (m.t === 'grant' && player.isDj && (m.perm === 'stage' || m.perm === 'vip' || m.perm === 'lights')) {
      // The DJ invites someone on stage / into the green room / onto the light desk, or takes it back.
      const target = players.get(m.id);
      if (!target || target.isDj) return;
      target[m.perm] = !!m.on;
      broadcast({ t: 'perms', id: target.id, stage: target.stage, vip: target.vip, lights: target.lights, perm: m.perm, on: !!m.on });
      if (!canStand(target.x, target.z, target)) {
        // Walk them back out to the dance floor.
        target.x = (Math.random() - 0.5) * 8;
        target.z = 2 + Math.random() * 4;
        target.moved = true;
        if (target.ws.readyState === 1) target.ws.send(JSON.stringify({ t: 'tp', x: target.x, z: target.z }));
      }
    }
  });

  ws.on('close', () => {
    clearInterval(rateTimer);
    clearTimeout(helloTimeout);
    if (player && players.get(player.id) === player) {
      players.delete(player.id);
      broadcast({ t: 'leave', id: player.id });
    }
  });
  ws.on('error', () => {});
});

// Send everyone the positions of whoever moved since last tick.
setInterval(() => {
  const moved = [];
  for (const p of players.values()) {
    if (!p.moved) continue;
    p.moved = false;
    moved.push([p.id, Math.round(p.x * 100) / 100, Math.round(p.z * 100) / 100, Math.round(p.ry * 100) / 100]);
  }
  if (moved.length) broadcast({ t: 'pos', m: moved });
}, TICK_MS);

// Drop dead connections (closed laptops, lost Wi-Fi).
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws._dead) { ws.terminate(); continue; }
    ws._dead = true;
    ws.ping();
  }
}, 30000);
wss.on('connection', (ws) => ws.on('pong', () => (ws._dead = false)));

// Forget old login checks.
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tokenCache) if (v.expires < now) tokenCache.delete(k);
}, 60000);

server.listen(PORT, () => {
  console.log(`DJ club running at http://localhost:${PORT}`);
  console.log(`Channel: ${TWITCH_CHANNEL || '(not set)'} | Twitch login: ${TWITCH_CLIENT_ID ? 'on' : 'off'} | Guests: ${ALLOW_GUESTS ? 'allowed' : 'off'} | Max: ${MAX_PLAYERS}`);
});
