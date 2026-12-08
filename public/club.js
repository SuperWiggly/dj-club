import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { CSS3DRenderer, CSS3DObject } from 'three/addons/renderers/CSS3DRenderer.js';

const $ = (id) => document.getElementById(id);
const config = await fetch('/config.json').then((r) => r.json());
// The light show. The DJ or a light operator changes it from the light desk; the server sends it to everyone.
let lights = { look: 'rainbow', color: '#ff2bd6', beams: 'fan', beamColor: '#ffffff', strobe: false, speed: 1, bpm: 124, beatAt: Date.now(), drop: 0, track: '' };
let clockOffset = 0; // server time minus this computer's time
const serverNow = () => Date.now() + clockOffset;
const currentBeat = () => Math.max(0, ((serverNow() - lights.beatAt) / 60000) * lights.bpm);
const DROP_BEATS = 16; // how long a drop lasts
const FONT = '"Chakra Petch", system-ui, sans-serif';

// ---------------------------------------------------------------- login
const TOKEN_KEY = 'club.twitchToken';
const store = {
  get(k, s = localStorage) { try { return s.getItem(k); } catch { return null; } },
  set(k, v, s = localStorage) { try { s.setItem(k, v); } catch {} },
  del(k, s = localStorage) { try { s.removeItem(k); } catch {} },
};

// Coming back from Twitch login: the token is in the address bar after "#".
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get('access_token')) {
  store.set(TOKEN_KEY, hash.get('access_token'), sessionStorage);
  history.replaceState(null, '', location.pathname + location.search);
} else if (hash.get('error')) {
  $('error').textContent = 'Twitch login was cancelled.';
  history.replaceState(null, '', location.pathname + location.search);
}

if (config.channel) $('subtitle').textContent = `Come dance while ${config.channel} plays live.`;
if (config.clientId) $('twitchLogin').hidden = false;
if (config.allowGuests) $('guestBox').hidden = false;
// The club plays its own copy of the stream, which Twitch doesn't count as a view.
if (config.streamUrl && config.channel) {
  $('twitchTip').innerHTML = `Keep <a href="https://twitch.tv/${config.channel}" target="_blank" rel="noopener">twitch.tv/${config.channel}</a> open in another tab so you count as a viewer.`;
  $('twitchTip').hidden = false;
}
if (!config.clientId && !config.allowGuests) $('error').textContent = 'Login is not set up yet.';

$('twitchLogin').onclick = () => {
  const p = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: location.origin + '/',
    response_type: 'token',
    scope: '',
  });
  location.href = 'https://id.twitch.tv/oauth2/authorize?' + p;
};
$('guestJoin').onclick = () => connect({ guestName: $('guestName').value });
$('guestName').addEventListener('keydown', (e) => e.key === 'Enter' && $('guestJoin').click());

// ---------------------------------------------------------------- network
let ws = null;
let me = null;
function send(msg) { if (ws?.readyState === 1) ws.send(JSON.stringify(msg)); }

function connect(hello) {
  $('error').textContent = 'Joining…';
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => send({ t: 'hello', ...hello });
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (e.code === 4002) store.del(TOKEN_KEY, sessionStorage);
    leaveClub(e.reason || 'Disconnected. Refresh to rejoin.');
  };
}

function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      me = m.you;
      for (const p of m.players) addAvatar(p);
      setLights(m.lights, m.now);
      local.x = me.x; local.z = me.z; local.ry = me.isDj ? 0 : me.ry;
      $('crowdBtn').hidden = !me.isDj;
      $('lightsBtn').hidden = !me.lights;
      // The DJ looks out at the crowd; everyone else looks toward the booth.
      camYaw = me.isDj ? Math.PI : 0;
      enterClub();
      // Clicking Join counts as permission for sound (logging in through Twitch reloads the page, so it doesn't).
      if (navigator.userActivation?.isActive) wantSound = true;
      updateSound();
      break;
    case 'join': addAvatar(m.p); if (m.p.isDj) renderNowPlaying(); break;
    case 'leave':
      avatars.get(m.id)?.dispose(); avatars.delete(m.id); updateCount();
      if (djMenuFor === m.id) closeDjMenu();
      renderCrowd();
      break;
    case 'pos':
      for (const [id, x, z, ry] of m.m) {
        if (id === me?.id) continue;
        const a = avatars.get(id);
        if (a) { a.tx = x; a.tz = z; a.try = ry; }
      }
      break;
    case 'dance': avatars.get(m.id)?.setDance(m.d); break;
    case 'lights': setLights(m.lights, m.now); break;
    case 'emote': avatars.get(m.id)?.emote(m.e); break;
    case 'perms': {
      const a = avatars.get(m.id);
      if (a) a.setPerms(m.stage, m.vip, m.lights);
      if (m.id === me?.id) {
        me.stage = m.stage; me.vip = m.vip; me.lights = m.lights;
        $('lightsBtn').hidden = !me.lights;
        if (!me.lights) $('desk').hidden = true;
        if (m.perm === 'lights') toast(m.on ? 'The DJ handed you the lights. Tap Lights to run the show.' : 'The DJ took the lights back');
        else {
          const what = m.perm === 'stage' ? 'on stage' : 'into the green room';
          toast(m.on ? `The DJ invited you ${what}` : `The DJ took back your access ${m.perm === 'stage' ? 'to the stage' : 'to the green room'}`);
        }
      }
      if (djMenuFor === m.id) openDjMenu(m.id);
      renderCrowd();
      break;
    }
    case 'tp':
      local.x = m.x; local.z = m.z; target = null;
      break;
  }
}

function enterClub() {
  $('login').hidden = true;
  $('hud').hidden = false;
  $('error').textContent = '';
  updateCount();
}
function leaveClub(reason) {
  for (const a of avatars.values()) a.dispose();
  avatars.clear();
  me = null;
  $('hud').hidden = true;
  $('login').hidden = false;
  $('error').textContent = reason;
}
let toastTimer = 0;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4000);
}
function updateCount() {
  const n = avatars.size;
  $('count').textContent = `${n} in the club`;
  renderCrowd();
}

// ---------------------------------------------------------------- 3D setup
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x030304, 0); // see-through where nothing is drawn, so the Twitch player behind can show

const scene = new THREE.Scene();
const BASE_FOG = new THREE.Color(0x030304);
scene.fog = new THREE.Fog(0x030304, 26, 70);

// Glow (bloom) makes lasers and lights look bright and hazy. It's heavy, so phones skip it.
const lowPower = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('nobloom');
let composer = null, bloom = null, cssRenderer = null;
// A soft studio reflection so black chrome actually looks like chrome.
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 75 : 60;
  camera.updateProjectionMatrix();
  composer?.setSize(w, h);
  cssRenderer?.setSize(w, h);
}
addEventListener('resize', resize);
resize();

const hemi = new THREE.HemisphereLight(0xb8bcc8, 0x050506, 0.5);
scene.add(hemi);
const HEMI_SKY = new THREE.Color(0xb8bcc8);
const keyLight = new THREE.DirectionalLight(0xffffff, 0.5);
keyLight.position.set(4, 10, 8);
scene.add(keyLight);

const { room, stage, vip, door } = config;
const W = room.maxX - room.minX + 2, D = room.maxZ - room.minZ + 2;
const CX = (room.maxX + room.minX) / 2, CZ = (room.maxZ + room.minZ) / 2;
const H = 16; // ceiling height: tall, so lights on the trusses can shine down and up
const BACK_Z = room.minZ - 1;
const VIP_H = 4.8;
const VIP_BOX = { minX: vip.minX - 0.6, maxX: vip.maxX + 1.1, minZ: vip.minZ - 1.1, maxZ: BACK_Z };

// ---- Sigils: spiky, mirrored line art drawn on a canvas (the "cyber sigilism" look)
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// A curve that starts thick and ends in a sharp point.
function thorn(ctx, pts, width) {
  const steps = 28;
  let prev = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [a, b, c] = pts;
    const x = (1 - t) ** 2 * a[0] + 2 * (1 - t) * t * b[0] + t * t * c[0];
    const y = (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * b[1] + t * t * c[1];
    if (prev) {
      ctx.lineWidth = Math.max(0.6, width * (1 - t) ** 1.4);
      ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(x, y); ctx.stroke();
    }
    prev = [x, y];
  }
}
function sigilCanvas(seed, color = '#e6e9f0', size = 512) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const r = rng(seed);
  const k = size / 512;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.shadowColor = color;
  ctx.shadowBlur = 6 * k;
  const mid = size / 2;
  // Spine
  thorn(ctx, [[mid, mid], [mid, mid - 120 * k], [mid, 30 * k]], 7 * k);
  thorn(ctx, [[mid, mid], [mid, mid + 120 * k], [mid, size - 30 * k]], 7 * k);
  // Mirrored arms with small thorns branching off
  const arms = 3 + Math.floor(r() * 3);
  for (let i = 0; i < arms; i++) {
    const y0 = mid + (r() - 0.5) * 300 * k;
    const cx = 60 + r() * 120, cy = (r() - 0.5) * 260;
    const ex = 90 + r() * 140, ey = (r() - 0.5) * 380;
    const w = (3 + r() * 4) * k;
    const tx = 30 + r() * 60, ty = (r() - 0.5) * 120;
    for (const s of [-1, 1]) {
      const p0 = [mid, y0], p1 = [mid + s * cx * k, y0 + cy * k], p2 = [mid + s * ex * k, y0 + ey * k];
      thorn(ctx, [p0, p1, p2], w);
      const bx = (p0[0] + 2 * p1[0] + p2[0]) / 4, by = (p0[1] + 2 * p1[1] + p2[1]) / 4;
      thorn(ctx, [[bx, by], [bx + s * tx * 0.5 * k, by + ty * 0.2 * k], [bx + s * tx * k, by + ty * k]], w * 0.6);
    }
  }
  // Small diamond at the heart
  ctx.lineWidth = 2.5 * k;
  ctx.beginPath();
  ctx.moveTo(mid, mid - 18 * k); ctx.lineTo(mid + 10 * k, mid); ctx.lineTo(mid, mid + 18 * k); ctx.lineTo(mid - 10 * k, mid);
  ctx.closePath(); ctx.stroke();
  return c;
}
// A round sigil, used as the marker under your own avatar.
function ringSigilCanvas(size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const m = size / 2;
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(m, m, m * 0.62, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const p = (ang, rad) => [m + Math.cos(ang) * rad, m + Math.sin(ang) * rad];
    thorn(ctx, [p(a, m * 0.62), p(a + 0.25, m * 0.8), p(a + 0.5, m * 0.96)], 5);
    thorn(ctx, [p(a, m * 0.62), p(a - 0.12, m * 0.5), p(a - 0.3, m * 0.42)], 3);
  }
  return c;
}
function canvasTexture(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function decal(seed, sizeM, x, y, z, ry, color, opacity = 0.45) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(sizeM, sizeM),
    new THREE.MeshBasicMaterial({ map: canvasTexture(sigilCanvas(seed, color)), transparent: true, opacity, depthWrite: false }),
  );
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
  return m;
}
// The login screen gets a faint sigil behind the card.
try { $('login').style.setProperty('--sigil', `url(${sigilCanvas(7, '#ffffff').toDataURL()})`); } catch {}

// ---- Room
const floorMat = new THREE.MeshStandardMaterial({ color: 0x070708, roughness: 0.3, metalness: 0.6 });
const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
floor.rotation.x = -Math.PI / 2;
floor.position.set(CX, 0, CZ);
scene.add(floor);

const wallMat = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.85, metalness: 0.2, envMapIntensity: 0.15 });
function wall(w, x, z, ry) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), wallMat);
  m.position.set(x, H / 2, z);
  m.rotation.y = ry;
  scene.add(m);
}
function box(w, h, d, x, y, z, mat = wallMat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  scene.add(m);
  return m;
}
wall(W, CX, room.maxZ + 1, Math.PI);
wall(D, room.minX - 1, CZ, Math.PI / 2);
wall(D, room.maxX + 1, CZ, -Math.PI / 2);
// Back wall (a solid slab, so the green room behind it can't see through) with a doorway.
const doorL = door.minX - 0.2, doorR = door.maxX + 0.2, DOOR_H = 3.2;
const wallL = room.minX - 1, wallR = room.maxX + 1;
box(doorL - wallL, H, 0.2, (wallL + doorL) / 2, H / 2, BACK_Z - 0.1);
box(wallR - doorR, H, 0.2, (wallR + doorR) / 2, H / 2, BACK_Z - 0.1);
box(doorR - doorL, H - DOOR_H, 0.2, (doorL + doorR) / 2, DOOR_H + (H - DOOR_H) / 2, BACK_Z - 0.1);

const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({ color: 0x020203 }));
ceiling.rotation.x = Math.PI / 2;
ceiling.position.set(CX, H, CZ);
scene.add(ceiling);

// Thin chrome lines along the walls
const chromeLine = new THREE.MeshBasicMaterial({ color: 0x8e939e });
function line(w, x, y, z, ry) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, 0.035), chromeLine);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
}
for (const y of [1.2, 8.4, 15.2]) {
  line(D, room.minX - 0.97, y, CZ, Math.PI / 2);
  line(D, room.maxX + 0.97, y, CZ, Math.PI / 2);
  line(W, CX, y, room.maxZ + 0.97, 0);
}
// Light-up dance floor tiles
const TILE = 2;
const tiles = [];
for (let x = -11; x <= 11; x += TILE) for (let z = -3; z <= 15; z += TILE) tiles.push([x, z]);
const tileMesh = new THREE.InstancedMesh(
  new THREE.BoxGeometry(TILE * 0.94, 0.04, TILE * 0.94),
  new THREE.MeshBasicMaterial({ color: 0xffffff }),
  tiles.length,
);
const tmp = new THREE.Object3D();
tiles.forEach(([x, z], i) => {
  tmp.position.set(x, 0.02, z);
  tmp.updateMatrix();
  tileMesh.setMatrixAt(i, tmp.matrix);
  tileMesh.setColorAt(i, new THREE.Color(0x000000));
});
scene.add(tileMesh);

// ---- Stage and DJ booth
const stageH = 0.6;
const blackChrome = new THREE.MeshStandardMaterial({ color: 0x0a0a0c, metalness: 0.9, roughness: 0.22 });
const stageMesh = new THREE.Mesh(
  new THREE.BoxGeometry(stage.maxX - stage.minX + 1, stageH, stage.maxZ - stage.minZ + 1),
  new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 0.4, metalness: 0.5 }),
);
stageMesh.position.set((stage.minX + stage.maxX) / 2, stageH / 2, (stage.minZ + stage.maxZ) / 2 - 0.5);
scene.add(stageMesh);
const edgeMat = new THREE.MeshBasicMaterial({ color: 0xe6e9f0 });
box(stage.maxX - stage.minX + 1, 0.04, 0.04, 0, stageH, stage.maxZ + 0.02, edgeMat);

const booth = new THREE.Group();
booth.position.set(0, stageH, -6);
scene.add(booth);
const boothBody = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.1, 1.1), blackChrome);
boothBody.position.y = 0.55;
booth.add(boothBody);
const boothFront = new THREE.Mesh(
  new THREE.PlaneGeometry(4.0, 1.0),
  new THREE.MeshBasicMaterial({ map: canvasTexture(sigilCanvas(41, '#ffffff', 512)), transparent: true, opacity: 0.55, depthWrite: false }),
);
boothFront.position.set(0, 0.55, 0.56);
boothFront.scale.set(1, 1, 1);
booth.add(boothFront);
const boothStripMat = new THREE.MeshBasicMaterial({ color: 0xff2a4d });
const boothStrip = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.05, 0.02), boothStripMat);
boothStrip.position.set(0, 1.08, 0.56);
booth.add(boothStrip);
const decks = [];
for (const x of [-1.2, 1.2]) {
  const deck = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 0.05, 32),
    new THREE.MeshStandardMaterial({ color: 0x151517, metalness: 0.9, roughness: 0.2 }),
  );
  deck.position.set(x, 1.13, 0);
  deck.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.04), edgeMat));
  booth.add(deck);
  decks.push(deck);
}
const mixer = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.06, 0.7), blackChrome);
mixer.position.set(0, 1.13, 0);
booth.add(mixer);

// ---- Big screen behind the booth.
// When the club's own copy of the stream is live, it plays right on this screen (see startClubStream).
// Otherwise it shows visuals, with the flat Twitch player laid over it (see #player).
const SCREEN_W = 16, SCREEN_H = 9, SCREEN_Y = 6.4, SCREEN_Z = BACK_Z + 0.05;
const screenCanvas = document.createElement('canvas');
screenCanvas.width = 1024; screenCanvas.height = 576;
const screenCtx = screenCanvas.getContext('2d');
const screenTex = canvasTexture(screenCanvas);
const screenSigil = sigilCanvas(77, '#ffffff', 512);
const screen = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), new THREE.MeshBasicMaterial({ map: screenTex, fog: false }));
screen.position.set(0, SCREEN_Y, SCREEN_Z);
scene.add(screen);
const frameMat = new THREE.MeshStandardMaterial({ color: 0xc8ccd6, metalness: 1, roughness: 0.15 });
for (const [w, h, x, y] of [
  [SCREEN_W + 0.16, 0.08, 0, SCREEN_H / 2 + 0.04], [SCREEN_W + 0.16, 0.08, 0, -SCREEN_H / 2 - 0.04],
  [0.08, SCREEN_H, SCREEN_W / 2 + 0.04, 0], [0.08, SCREEN_H, -SCREEN_W / 2 - 0.04, 0],
]) {
  box(w, h, 0.05, x, SCREEN_Y + y, SCREEN_Z + 0.01, frameMat);
}
let streamLive = false;
function drawScreen(t, pulse) {
  const c = screenCtx, w = screenCanvas.width, h = screenCanvas.height;
  c.fillStyle = '#030304';
  c.fillRect(0, 0, w, h);
  // Spinning sigil that kicks on the beat
  c.save();
  c.translate(w / 2, h / 2);
  c.rotate(Math.sin(t * 0.3) * 0.25);
  const s = 1.05 + pulse * 0.08;
  c.scale(s, s);
  c.globalAlpha = 0.35 + pulse * 0.35;
  c.drawImage(screenSigil, -256, -256);
  c.restore();
  c.globalAlpha = 1;
  // Channel name and live status
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#e9ecf3';
  c.font = `700 72px ${FONT}`;
  c.fillText('SUPER LONER CLUB', w / 2, h / 2 + 140);
  if (config.channel) {
    c.font = `600 30px ${FONT}`;
    c.fillStyle = '#8b8f99';
    c.fillText(`twitch.tv/${config.channel}`, w / 2, h / 2 + 200);
  }
  c.font = `700 34px ${FONT}`;
  if (streamLive) {
    c.fillStyle = `rgba(255,42,77,${0.6 + pulse * 0.4})`;
    c.fillText('●  LIVE', w / 2, h / 2 - 180);
  } else {
    c.fillStyle = '#8b8f99';
    c.fillText('OFFLINE', w / 2, h / 2 - 180);
  }
  // Scanlines
  c.fillStyle = 'rgba(255,255,255,0.03)';
  for (let y = 0; y < h; y += 4) c.fillRect(0, y, w, 1);
  screenTex.needsUpdate = true;
}

// ---- The stream: a flat Twitch player in the corner of the screen
let twitchPlayer = null;
function startTwitchPlayer() {
  if (!config.channel) return;
  try {
    if (!window.Twitch?.Player) throw new Error('Twitch player script did not load');
    twitchPlayer = new Twitch.Player('twitchPlayer', {
      channel: config.channel,
      parent: [location.hostname],
      width: '100%', height: '100%',
      muted: true, autoplay: true,
    });
    twitchPlayer.addEventListener(Twitch.Player.ONLINE, () => (streamLive = true));
    twitchPlayer.addEventListener(Twitch.Player.OFFLINE, () => (streamLive = false));
  } catch (err) {
    console.error(err);
    twitchPlayer = null;
    $('twitchPlayer').textContent = "Couldn't load the stream. Watch on twitch.tv/" + config.channel;
  }
}
if (!config.channel) $('player').hidden = true;

// ---- The club's own copy of the stream (STREAM_URL), drawn onto the 3D screen as a video texture.
// OBS sends a second copy to our media server. Unlike Twitch's player, we're allowed to read this
// video's pixels, so it can sit in 3D with real perspective. Two ways to receive it:
//  - WebRTC (about 1 s behind the DJ). The server converts the sound to Opus for it at /clubrtc.
//  - HLS (a few seconds behind) at /club, for networks that block WebRTC.
let clubVideo = null, videoLive = false, wantSound = false, streamMode = '';
let soundOff = false; // you muted it yourself, so taps elsewhere don't turn it back on
function startClubStream() {
  if (!config.streamUrl) return;
  const base = new URL(config.streamUrl).origin;
  const v = document.createElement('video');
  Object.assign(v, { muted: true, playsInline: true, autoplay: true, crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', '');
  v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.append(v);
  clubVideo = v;
  const videoTex = new THREE.VideoTexture(v);
  videoTex.colorSpace = THREE.SRGBColorSpace;

  let hls = null, pc = null, rtcBlocked = false, retry = null, lastTime = -1, stuckFor = 0;
  const goLive = () => {
    if (videoLive) return;
    videoLive = true;
    screen.material.map = videoTex;
    screen.material.needsUpdate = true;
    try { twitchPlayer?.pause(); } catch {} // no need for both
    updateSound();
  };
  const stop = () => {
    if (hls) { hls.destroy(); hls = null; }
    if (pc) { pc.close(); pc = null; }
    v.srcObject = null;
    v.removeAttribute('src'); v.load();
  };
  const goOffline = (wait = 10000) => {
    stop();
    if (videoLive) {
      videoLive = false;
      screen.material.map = screenTex;
      screen.material.needsUpdate = true;
      try { twitchPlayer?.play(); } catch {}
      updateSound();
    }
    clearTimeout(retry);
    retry = setTimeout(load, wait); // check again in 10 s
  };

  async function loadWebRTC() {
    streamMode = 'webrtc';
    const conn = (pc = new RTCPeerConnection());
    conn.addTransceiver('video', { direction: 'recvonly' });
    conn.addTransceiver('audio', { direction: 'recvonly' });
    const media = new MediaStream();
    conn.ontrack = (e) => media.addTrack(e.track);
    await conn.setLocalDescription(await conn.createOffer());
    // Send the offer once our network addresses are gathered (or after 2 s).
    await new Promise((done) => {
      if (conn.iceGatheringState === 'complete') return done();
      conn.addEventListener('icegatheringstatechange', () => conn.iceGatheringState === 'complete' && done());
      setTimeout(done, 2000);
    });
    const res = await fetch(`${base}/clubrtc/whep`, {
      method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: conn.localDescription.sdp,
    });
    if (pc !== conn) return;
    if (res.status === 404) {
      // No WebRTC copy. If the server's sound converter is down but the stream itself is up, use HLS this time.
      stop();
      const hlsUp = await fetch(`${base}/club/index.m3u8`).then((r) => r.ok, () => false);
      return hlsUp ? loadHlsScript() : goOffline(); // otherwise the DJ isn't sending the club copy right now
    }
    if (!res.ok) throw new Error('WebRTC answer ' + res.status);
    await conn.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    // WebRTC that never shows a picture (a network that blocks it, or video WebRTC can't carry):
    // switch to HLS. WebRTC that drops after playing: the stream ended.
    const giveUp = () => {
      if (pc !== conn) return;
      if (videoLive) return goOffline();
      rtcBlocked = true;
      goOffline(0);
    };
    conn.addEventListener('connectionstatechange', () => {
      const state = conn.connectionState;
      if (state === 'failed' || state === 'closed' || (state === 'disconnected' && !videoLive)) giveUp();
    });
    setTimeout(() => !videoLive && giveUp(), 8000);
    v.srcObject = media;
    v.play().catch(() => {});
  }

  function loadHls() {
    streamMode = 'hls';
    const url = `${base}/club/index.m3u8`;
    if (window.Hls?.isSupported()) {
      hls = new Hls({ liveSyncDurationCount: 2, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2 });
      // HLS stopped too: the stream is off. Try WebRTC again first next time.
      hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) { rtcBlocked = false; goOffline(); } });
      hls.loadSource(url);
      hls.attachMedia(v);
    } else if (v.canPlayType('application/vnd.apple.mpegurl')) {
      v.src = url; // Safari and iPhones play HLS natively
    } else return goOffline();
    v.play().catch(() => {});
  }

  let hlsReady = null;
  function load() {
    lastTime = -1; stuckFor = 0;
    if (!rtcBlocked && window.RTCPeerConnection) {
      return loadWebRTC().catch((err) => { console.warn('WebRTC:', err); rtcBlocked = true; goOffline(0); });
    }
    loadHlsScript();
  }
  function loadHlsScript() {
    hlsReady ??= new Promise((done) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.3/dist/hls.min.js';
      script.onload = script.onerror = done;
      document.head.append(script);
    });
    hlsReady.then(loadHls);
  }
  v.addEventListener('playing', goLive);
  v.addEventListener('error', () => !hls && !pc && goOffline());
  v.addEventListener('ended', () => goOffline());
  // If the picture freezes for 8 s (you stopped streaming, or the connection dropped), go back to visuals.
  setInterval(() => {
    if (!videoLive) return;
    if (v.currentTime === lastTime) stuckFor += 2; else stuckFor = 0;
    lastTime = v.currentTime;
    if (stuckFor >= 8) goOffline();
  }, 2000);
  load();
}

// Browsers only allow sound after you click or tap something. Joining counts, and so does any tap after.
function updateSound() {
  const btn = $('soundBtn');
  btn.hidden = !videoLive || !me;
  if (!clubVideo) return;
  clubVideo.muted = !wantSound;
  if (wantSound) clubVideo.play().catch(() => {});
  btn.textContent = wantSound ? '🔊 Sound on' : '🔇 Tap for sound';
}
function soundFromGesture() {
  if (!me || wantSound || soundOff) return;
  wantSound = true;
  updateSound();
}
$('soundBtn').onclick = (e) => {
  e.stopPropagation();
  wantSound = !wantSound;
  soundOff = !wantSound;
  updateSound();
};
for (const type of ['pointerdown', 'keydown']) addEventListener(type, soundFromGesture, true);

// The Twitch player sits on the wall behind the stage, in real 3D perspective. It's drawn by the browser
// underneath the 3D view, and the screen in the 3D view becomes a see-through window onto it, so the DJ,
// lights and people in front of it still cover it properly. (Twitch may refuse to play a tilted player;
// the club's own stream copy, STREAM_URL, is the long-term answer.)
const cssScene = new THREE.Scene();
cssRenderer = new CSS3DRenderer();
cssRenderer.setSize(innerWidth, innerHeight);
cssRenderer.domElement.id = 'wallLayer';
document.body.prepend(cssRenderer.domElement);
const PLAYER_PX_W = 1280, PLAYER_PX_H = 720;
const playerObj = new CSS3DObject($('player'));
playerObj.position.set(0, SCREEN_Y, SCREEN_Z);
playerObj.scale.setScalar(SCREEN_W / PLAYER_PX_W);
cssScene.add(playerObj);
const screenWindowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, blending: THREE.NoBlending });
const screenVisualsMat = screen.material;
function placePlayer() {
  const show = !!twitchPlayer && !videoLive && !(me && inGreenRoom(local.z));
  $('player').classList.toggle('on', show);
  screen.material = show ? screenWindowMat : screenVisualsMat;
  if (show) cssRenderer.render(cssScene, camera);
}

// ---- Green room / VIP lounge behind the back wall
{
  const bx = VIP_BOX, w = bx.maxX - bx.minX, d = bx.maxZ - bx.minZ;
  const cx = (bx.minX + bx.maxX) / 2, cz = (bx.minZ + bx.maxZ) / 2;
  const vFloor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMat);
  vFloor.rotation.x = -Math.PI / 2;
  vFloor.position.set(cx, 0.001, cz);
  scene.add(vFloor);
  floor.userData.extra = vFloor;
  const vCeil = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ color: 0x020203 }));
  vCeil.rotation.x = Math.PI / 2;
  vCeil.position.set(cx, VIP_H, cz);
  scene.add(vCeil);
  box(w, VIP_H, 0.2, cx, VIP_H / 2, bx.minZ - 0.1);
  box(0.2, VIP_H, d, bx.minX - 0.1, VIP_H / 2, cz);
  box(0.2, VIP_H, d, bx.maxX + 0.1, VIP_H / 2, cz);
  // Lounge furniture: black leather sofas, a chrome-topped bar
  const leather = new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.55, metalness: 0.1 });
  box(4, 0.45, 1, cx - 1, 0.23, bx.minZ + 0.6, leather);
  box(4, 0.8, 0.25, cx - 1, 0.6, bx.minZ + 0.2, leather);
  box(1, 0.45, 3, bx.minX + 0.6, 0.23, cz - 0.5, leather);
  box(0.25, 0.8, 3, bx.minX + 0.2, 0.6, cz - 0.5, leather);
  box(0.7, 1.05, 3.2, bx.maxX - 0.5, 0.53, cz, blackChrome);
  box(0.8, 0.05, 3.3, bx.maxX - 0.5, 1.08, cz, frameMat);
  const red = new THREE.PointLight(0xff2a4d, 6, 9, 1.5);
  red.position.set(cx, 3.6, cz);
  scene.add(red);
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xff2a4d });
  box(w, 0.03, 0.03, cx, 3.9, bx.minZ + 0.02, lineMat);
}
// Doorway: chrome frame, a red bar across it, and a sign above
for (const x of [doorL, doorR]) box(0.06, DOOR_H, 0.26, x, DOOR_H / 2, BACK_Z - 0.1, frameMat);
box(doorR - doorL + 0.06, 0.06, 0.26, (doorL + doorR) / 2, DOOR_H, BACK_Z - 0.1, frameMat);
const ropeMat = new THREE.MeshBasicMaterial({ color: 0xff2a4d, transparent: true, opacity: 0.8 });
const rope = box(doorR - doorL, 0.03, 0.03, (doorL + doorR) / 2, 1.0, BACK_Z + 0.05, ropeMat);
const vipSign = textSprite('GREEN ROOM · VIP', { size: 40, border: '#ff2a4d' });
vipSign.position.set((doorL + doorR) / 2, DOOR_H + 0.45, BACK_Z + 0.15);
vipSign.scale.multiplyScalar(1.4);
scene.add(vipSign);

// ---- Light rig: truss, wide beams, lasers. updateLights() runs every frame and follows `lights`.
const trussMat = new THREE.MeshStandardMaterial({ color: 0x111114, metalness: 0.8, roughness: 0.4 });
const TRUSS_Y = 9; // the lighting grid hangs mid-height, with open space above it
function truss(len, x, z, alongX) {
  // Two rails with cross bars, like a real lighting truss.
  for (const o of [-0.18, 0.18]) {
    alongX ? box(len, 0.06, 0.06, x, TRUSS_Y + o, z, trussMat) : box(0.06, 0.06, len, x, TRUSS_Y + o, z, trussMat);
  }
  for (let i = -len / 2; i <= len / 2; i += 0.8) {
    alongX ? box(0.03, 0.36, 0.03, x + i, TRUSS_Y, z, trussMat) : box(0.03, 0.36, 0.03, x, TRUSS_Y, z + i, trussMat);
  }
}
truss(22, 0, -4.4, true); // over the front of the stage
truss(36, 0, 6, true); // across the middle of the room
truss(36, 0, 15, true); // across the back of the room
truss(28, room.minX + 0.4, 6, false); // left wall
truss(28, room.maxX - 0.4, 6, false); // right wall
// Chains from the trusses up to the ceiling
for (const [x, z] of [[-10, -4.4], [10, -4.4], [-17, 6], [0, 6], [17, 6], [-17, 15], [0, 15], [17, 15]]) {
  box(0.03, H - TRUSS_Y, 0.03, x, (H + TRUSS_Y) / 2, z, trussMat);
}

// Wide soft beams hanging from the truss (the original moving lights)
const beams = [];
const beamGeo = new THREE.ConeGeometry(1.4, 9, 24, 1, true);
beamGeo.translate(0, -4.5, 0);
const beamColors = [0xff2bd6, 0x29e7ff, 0x9146ff, 0x3dff8b, 0xffd12b, 0xff2bd6];
beamColors.forEach((c, i) => {
  const mat = new THREE.MeshBasicMaterial({
    color: c, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide, fog: false,
  });
  const beam = new THREE.Mesh(beamGeo, mat);
  beam.position.set(-15 + i * 6, TRUSS_Y - 0.2, i % 2 ? 15 : 6);
  beam.userData.rainbow = new THREE.Color(c);
  scene.add(beam);
  beams.push(beam);
});
const spots = [0xff2bd6, 0x29e7ff, 0x9146ff].map((c, i) => {
  const l = new THREE.PointLight(c, 30, 16, 1.6);
  l.position.set(-8 + i * 8, 5, 6);
  l.userData.rainbow = new THREE.Color(c);
  scene.add(l);
  return l;
});
// One big light that floods the whole room in a color during washes and drops.
const flood = new THREE.PointLight(0xffffff, 0, 60, 0.6);
flood.position.set(0, 9, 6);
scene.add(flood);

// Lasers. Each beam is drawn by a small shader: a hot white-ish core inside a colored glow,
// fading with distance and shimmering where it passes through moving haze.
const NOISE_GLSL = `
  float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float haze(vec3 p, float t) {
    return 0.5 * noise3(p * 0.9 + vec3(t * 0.25, t * 0.1, 0.0)) + 0.5 * noise3(p * 2.3 - vec3(0.0, t * 0.35, t * 0.2));
  }`;
const fxTime = { value: 0 }; // shared clock for every laser shader
const laserGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 10, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2);
const laserShader = {
  vertexShader: `
    varying vec3 vN; varying vec3 vView; varying vec3 vWorld; varying float vAlong;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vWorld = w.xyz; vAlong = position.z;
      vN = normalize(mat3(modelMatrix) * normal);
      vView = cameraPosition - w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: `
    uniform vec3 color; uniform float opacity; uniform float time; uniform float len;
    varying vec3 vN; varying vec3 vView; varying vec3 vWorld; varying float vAlong;
    ${NOISE_GLSL}
    void main() {
      float ndv = abs(dot(normalize(vN), normalize(vView)));
      float core = pow(ndv, 28.0);
      float glow = pow(ndv, 3.0);
      float h = 0.35 + 1.1 * haze(vWorld, time);
      float dist = vAlong * len;
      float fade = smoothstep(0.0, 0.4, dist) * 0.25 + 0.75;
      fade *= 1.0 - smoothstep(4.0, 34.0, dist) * 0.55;
      vec3 c = color * glow * 0.55 * h + mix(color, vec3(1.0), 0.65) * core * (0.8 + 0.5 * h);
      gl_FragColor = vec4(c * opacity * fade, 1.0);
    }`,
};
function laserMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color() }, opacity: { value: 0 }, time: fxTime, len: { value: 1 } },
    ...laserShader, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
}
// A soft round glow, used for laser lenses and for the dots where beams hit walls.
const glowTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,.75)');
  grad.addColorStop(0.45, 'rgba(255,255,255,.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return canvasTexture(c);
})();
function glowSprite(size) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));
  s.scale.setScalar(size);
  s.visible = false;
  scene.add(s);
  return s;
}
// The laser projector boxes on the truss.
const housingGeo = new THREE.BoxGeometry(0.34, 0.2, 0.34);
const housingMat = new THREE.MeshStandardMaterial({ color: 0x0b0b0d, metalness: 0.7, roughness: 0.35 });
function projector(x, y, z) {
  const h = new THREE.Mesh(housingGeo, housingMat);
  h.position.set(x, y + 0.12, z);
  scene.add(h);
  return h;
}
function makeLaser(group, { housing = true, lens = true } = {}) {
  const mat = laserMaterial();
  const mesh = new THREE.Mesh(laserGeo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  group.add(mesh);
  return {
    mesh, mat, from: new THREE.Vector3(), to: new THREE.Vector3(), housing: housing ? projector(0, -50, 0) : null,
    lens: lens ? glowSprite(0.28) : null, dot: glowSprite(0.45),
  };
}
const hitPull = new THREE.Vector3();
function aimLaser(l, color, alpha) {
  const len = l.from.distanceTo(l.to);
  const on = alpha > 0.01 && len > 0.1;
  l.mesh.visible = on;
  if (l.housing) l.housing.position.set(l.from.x, l.from.y + 0.12, l.from.z);
  for (const s of [l.lens, l.dot]) if (s) s.visible = on;
  if (!on) return;
  l.mesh.position.copy(l.from);
  l.mesh.lookAt(l.to);
  l.mesh.scale.set(1, 1, len);
  l.mat.uniforms.color.value.copy(color);
  l.mat.uniforms.opacity.value = alpha;
  l.mat.uniforms.len.value = len;
  if (l.lens) {
    l.lens.position.copy(l.from);
    l.lens.material.color.copy(color).lerp(WHITE, 0.5);
    l.lens.material.opacity = Math.min(1, alpha * 1.4);
  }
  // A bright spot where the beam lands, pulled slightly off the wall so it isn't hidden inside it.
  hitPull.subVectors(l.from, l.to).setLength(0.08);
  l.dot.position.copy(l.to).add(hitPull);
  l.dot.material.color.copy(color);
  l.dot.material.opacity = alpha * 0.9;
}
const laserGroup = new THREE.Group();
scene.add(laserGroup);
// Crossfire: rows of white lasers firing across the room from both side walls.
const cross = [];
for (let i = 0; i < 28; i++) cross.push(makeLaser(laserGroup));
// Fan: lasers spreading out from one projector above the DJ booth toward the crowd.
const fan = [];
for (let i = 0; i < 14; i++) fan.push(makeLaser(laserGroup, { housing: i === 0, lens: i === 0 }));

// Liquid sky: a rippling sheet of laser light just above everyone's heads, fanning out from the stage.
const SKY_Y = 5.2, SKY_ORIGIN_Z = -4.6;
const skyMat = new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Color() }, opacity: { value: 0 }, time: fxTime },
  vertexShader: `
    uniform float time; varying vec3 vWorld;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      w.y += sin(w.x * 0.35 + time * 1.3) * 0.18 + sin(w.z * 0.5 - time * 0.9) * 0.14;
      vWorld = w.xyz;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: `
    uniform vec3 color; uniform float opacity; uniform float time; varying vec3 vWorld;
    ${NOISE_GLSL}
    void main() {
      vec2 d = vec2(vWorld.x, vWorld.z - (${SKY_ORIGIN_Z.toFixed(1)}));
      float dist = length(d);
      float ang = atan(d.x, d.y);
      float lines = pow(0.5 + 0.5 * sin(ang * 140.0 + time * 0.7), 18.0);
      float sheen = 0.18;
      float h = 0.3 + 1.2 * haze(vWorld * 0.6, time);
      float fan = smoothstep(1.25, 1.0, abs(ang));
      float fade = smoothstep(0.5, 2.5, dist) * (1.0 - smoothstep(14.0, 30.0, dist));
      vec3 c = color * (lines * 0.9 + sheen) * h * fan * fade;
      gl_FragColor = vec4(c * opacity, 1.0);
    }`,
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const sky = new THREE.Mesh(new THREE.PlaneGeometry(room.maxX - room.minX, room.maxZ - SKY_ORIGIN_Z, 48, 40), skyMat);
sky.rotation.x = -Math.PI / 2;
sky.position.set(0, SKY_Y, (room.maxZ + SKY_ORIGIN_Z) / 2);
sky.visible = false;
scene.add(sky);
const skyHousing = projector(0, SKY_Y - 0.12, SKY_ORIGIN_Z);
box(0.04, TRUSS_Y - SKY_Y - 0.2, 0.04, 0, (TRUSS_Y + SKY_Y) / 2, SKY_ORIGIN_Z, trussMat); // hanging rod
const skyLens = glowSprite(0.6);
skyLens.position.set(0, SKY_Y, SKY_ORIGIN_Z + 0.15);

// ---- Beam rig: dozens of sharp beam lights on the trusses and rings, moving together in shapes.
// Shapes come from the light desk: down, fan, pyramid (all meet on the dance floor), sunburst (up and out
// into the ceiling haze) and chase (straight down, running along each row).
const beamLightGeo = new THREE.CylinderGeometry(0.2, 0.04, 1, 10, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2);
const headGeo = new THREE.CylinderGeometry(0.16, 0.2, 0.34, 10);
const yokeGeo = new THREE.BoxGeometry(0.46, 0.08, 0.12);
const beamHeads = [];
function beamHead(x, y, z, group, idx, center) {
  const head = new THREE.Mesh(headGeo, housingMat);
  head.position.set(x, y - 0.25, z);
  const yoke = new THREE.Mesh(yokeGeo, trussMat);
  yoke.position.set(x, y - 0.05, z);
  scene.add(head, yoke);
  const mat = laserMaterial();
  const mesh = new THREE.Mesh(beamLightGeo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  laserGroup.add(mesh);
  beamHeads.push({
    mesh, mat, head, group, idx, center: center || new THREE.Vector3(x, y, z),
    from: new THREE.Vector3(x, y - 0.4, z), dir: new THREE.Vector3(0, -1, 0), aim: new THREE.Vector3(0, -1, 0),
    lens: glowSprite(0.35), dot: glowSprite(0.8),
  });
}
// Rows of heads on the trusses
const ROWS = [
  { z: -4.4, from: -9, to: 9, n: 8 },
  { z: 6, from: -16, to: 16, n: 12 },
  { z: 15, from: -16, to: 16, n: 10 },
];
ROWS.forEach((r, g) => {
  for (let i = 0; i < r.n; i++) beamHead(r.from + ((r.to - r.from) * i) / (r.n - 1), TRUSS_Y, r.z, g, i);
});
// Ring halos hanging over the dance floor, each with a circle of beam heads and hanging light tubes.
const RINGS = [
  { x: -9, z: 9, y: 12.2, r: 3.2 },
  { x: 9, z: 9, y: 12.2, r: 3.2 },
  { x: 0, z: 1.5, y: 13, r: 2.6 },
];
const ringMats = [];
const tubeMats = [];
const tubeGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 8);
RINGS.forEach((ring, g) => {
  const c = new THREE.Vector3(ring.x, ring.y, ring.z);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  ringMats.push(ringMat);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(ring.r, 0.11, 10, 72), ringMat);
  halo.rotation.x = Math.PI / 2;
  halo.position.copy(c);
  scene.add(halo);
  const frame = new THREE.Mesh(new THREE.TorusGeometry(ring.r, 0.2, 6, 48), trussMat);
  frame.rotation.x = Math.PI / 2;
  frame.position.set(c.x, c.y + 0.25, c.z);
  scene.add(frame);
  // Cables up to the ceiling
  for (let a = 0; a < 3; a++) {
    const ang = (a / 3) * Math.PI * 2;
    box(0.02, H - c.y, 0.02, c.x + Math.cos(ang) * ring.r, (H + c.y) / 2, c.z + Math.sin(ang) * ring.r, trussMat);
  }
  // Hanging light tubes of different lengths
  const n = 14;
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2;
    const len = 2.2 + ((i * 7) % 5) * 0.55;
    const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
    tubeMats.push({ m, g, i, n });
    const tube = new THREE.Mesh(tubeGeo, m);
    tube.scale.y = len;
    tube.position.set(c.x + Math.cos(ang) * (ring.r - 0.5), c.y - 0.2 - len / 2, c.z + Math.sin(ang) * (ring.r - 0.5));
    scene.add(tube);
  }
  const heads = 8;
  for (let i = 0; i < heads; i++) {
    const ang = (i / heads) * Math.PI * 2 + 0.2;
    beamHead(c.x + Math.cos(ang) * (ring.r + 0.05), c.y - 0.05, c.z + Math.sin(ang) * (ring.r + 0.05), 3 + g, i, c);
  }
});

// How far a beam goes before it hits the floor, ceiling or a wall.
const ROOM_BOX = { minX: room.minX - 1, maxX: room.maxX + 1, minZ: BACK_Z, maxZ: room.maxZ + 1 };
function hitDistance(o, d) {
  let t = 60;
  if (d.y < -1e-4) t = Math.min(t, (0.02 - o.y) / d.y);
  if (d.y > 1e-4) t = Math.min(t, (H - 0.02 - o.y) / d.y);
  if (d.x < -1e-4) t = Math.min(t, (ROOM_BOX.minX - o.x) / d.x);
  if (d.x > 1e-4) t = Math.min(t, (ROOM_BOX.maxX - o.x) / d.x);
  if (d.z < -1e-4) t = Math.min(t, (ROOM_BOX.minZ - o.z) / d.z);
  if (d.z > 1e-4) t = Math.min(t, (ROOM_BOX.maxZ - o.z) / d.z);
  return Math.max(0.1, t);
}
const beamColor = new THREE.Color();
const apex = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const beamTo = new THREE.Vector3();
function updateBeams(tt, beat, pulse, flash, dropping) {
  beamColor.set(lights.beamColor || '#ffffff');
  if (lights.colorMode === 'rainbow') beamColor.setHSL((beat / 16 + 0.5) % 1, 1, 0.6);
  let shape = effectiveBeams(beat) || 'fan';
  if (dropping) shape = Math.floor(beat / 4) % 2 ? 'sunburst' : 'pyramid';
  const on = shape !== 'off';
  // Where the pyramid's beams meet: drifting slowly around the dance floor.
  apex.set(Math.sin(tt * 0.3) * 4, 0.05, 7 + Math.cos(tt * 0.23) * 4);
  for (const b of beamHeads) {
    const onRing = b.group >= 3;
    const k = b.idx;
    let alpha = 0.55 + 0.45 * pulse;
    switch (shape) {
      case 'down':
        b.aim.set(Math.sin(tt * 0.5 + k) * 0.12, -1, Math.cos(tt * 0.4 + k) * 0.12);
        break;
      case 'fan': {
        // Each row opens and closes like a hand of cards, rows moving in opposite directions.
        const row = ROWS[b.group];
        const n = onRing ? 8 : row.n;
        const spread = (k / (n - 1) - 0.5) * 2; // -1 .. 1
        const open = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(tt * 0.9 + b.group * 1.3));
        if (onRing) tmpV.subVectors(b.from, b.center).setY(0).normalize().multiplyScalar(0.9 * open);
        else tmpV.set(spread * 1.1 * open, 0, Math.sin(tt * 0.7 + b.group) * 0.35);
        b.aim.set(tmpV.x, -1, tmpV.z);
        break;
      }
      case 'pyramid':
        b.aim.subVectors(apex, b.from);
        break;
      case 'sunburst': {
        // Up and outward into the ceiling haze, slowly turning.
        if (onRing) tmpV.subVectors(b.from, b.center).setY(0).normalize();
        else tmpV.set((k / ((ROWS[b.group].n - 1) || 1) - 0.5) * 2, 0, b.group === 0 ? -0.3 : 0.3);
        tmpV.applyAxisAngle(WORLD_UP, Math.sin(tt * 0.4) * 0.5);
        b.aim.set(tmpV.x * 1.3, onRing ? 0.35 : 0.6, tmpV.z * 1.3);
        break;
      }
      case 'chase': {
        b.aim.set(0, -1, 0.15);
        const n = onRing ? 8 : ROWS[b.group].n;
        const pos = (beat * 2) % n;
        const d = Math.min(Math.abs(k - pos), n - Math.abs(k - pos));
        alpha = Math.max(0.08, 1 - d * 0.55);
        break;
      }
    }
    if (shape === 'circle') {
      // Each beam draws a turning circle on the floor.
      const a = tt * 1.6 + k * 0.8 + b.group;
      b.aim.set(Math.cos(a) * 0.4, -1, Math.sin(a) * 0.4);
    } else if (shape === 'wave') {
      b.aim.set(Math.sin(beat * Math.PI * 0.5 - k * 0.6) * 0.7, -1, Math.cos(beat * Math.PI * 0.5 - k * 0.6 + b.group) * 0.25);
    } else if (shape === 'random') {
      // A new random spot on every beat (the same on everyone's screen, since it's worked out from the beat).
      const r = (n) => { const x = Math.sin((b.group * 97 + k * 13 + Math.floor(beat) * 7.13 + n) * 12.9898) * 43758.5453; return x - Math.floor(x); };
      b.aim.set((r(1) - 0.5) * 1.6, r(2) > 0.85 ? 0.6 : -1, (r(3) - 0.5) * 1.6);
    }
    // Tilt slider leans every downward beam toward the stage or the back of the room.
    if (b.aim.y < 0 && shape !== 'pyramid') b.aim.z += (lights.tilt || 0) * 1.4;
    b.aim.normalize();
    b.dir.lerp(b.aim, 0.12).normalize(); // heads swing smoothly to their new aim, like real motors
    const a = on ? alpha * flash * (dropping ? 1 : 0.85) : 0;
    b.mesh.visible = b.lens.visible = b.dot.visible = a > 0.01;
    if (!b.mesh.visible) continue;
    const len = hitDistance(b.from, b.dir);
    b.mesh.position.copy(b.from);
    beamTo.copy(b.from).addScaledVector(b.dir, len);
    b.mesh.lookAt(beamTo);
    b.mesh.scale.set(1, 1, len);
    const bc = lights.colorMode === 'chase' ? fixtureColor(k, beamColor, beat) : beamColor;
    b.mat.uniforms.color.value.copy(bc);
    b.mat.uniforms.opacity.value = a * 1.3 * hazeK;
    b.mat.uniforms.len.value = len;
    b.head.lookAt(beamTo); // the fixture turns to face where it shines
    b.head.rotateX(Math.PI / 2);
    b.lens.position.copy(b.from);
    b.lens.material.color.copy(beamColor).lerp(WHITE, 0.6);
    b.lens.material.opacity = Math.min(1, a * 1.5);
    b.dot.position.copy(beamTo).addScaledVector(b.dir, -0.08);
    b.dot.material.color.copy(beamColor);
    b.dot.material.opacity = a * 0.7;
  }
  // Rings glow in the beam color; their tubes ripple around the circle on the beat.
  const ringGlow = (on ? 0.5 + 0.5 * pulse : 0.25) * flash;
  const ringsOn = flash > 0 ? 1 : 0; // blackout turns the rings off too
  for (const m of ringMats) m.color.copy(beamColor).multiplyScalar((0.35 + ringGlow * 0.9) * ringsOn);
  for (const t of tubeMats) {
    const wave = 0.5 + 0.5 * Math.sin(beat * Math.PI - (t.i / t.n) * Math.PI * 4 + t.g);
    t.m.color.copy(beamColor).multiplyScalar((0.15 + 0.85 * wave * ringGlow) * (on ? 1 : 0.4) * ringsOn);
  }
}
const WORLD_UP = new THREE.Vector3(0, 1, 0);

// ---- More looks and effects: laser tunnel, ceiling grid, scanners, blinders, confetti.
// Tunnel: rings of laser light running from the stage toward the crowd, with lines along its length.
const TUNNEL_R = 7.5, TUNNEL_LEN = 26, TUNNEL_Z0 = -4.4;
const tunnelMat = new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Color() }, opacity: { value: 0 }, time: fxTime, beat: { value: 0 } },
  vertexShader: `varying vec3 vLocal; varying vec3 vWorld;
    void main() { vLocal = position; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform vec3 color; uniform float opacity; uniform float time; uniform float beat;
    varying vec3 vLocal; varying vec3 vWorld;
    ${NOISE_GLSL}
    void main() {
      float along = vLocal.y + ${(TUNNEL_LEN / 2).toFixed(1)};            // 0 at the stage end
      float ring = pow(0.5 + 0.5 * sin(along * 1.3 - beat * 3.14159), 40.0);   // rings rolling toward the crowd
      float ang = atan(vLocal.x, vLocal.z);
      float lines = pow(0.5 + 0.5 * sin(ang * 12.0), 60.0) * 0.7;
      float h = 0.35 + 1.1 * haze(vWorld * 0.5, time);
      float fade = 1.0 - smoothstep(${(TUNNEL_LEN * 0.6).toFixed(1)}, ${TUNNEL_LEN.toFixed(1)}, along);
      float floorCut = smoothstep(0.3, 1.2, vWorld.y);
      gl_FragColor = vec4(color * (ring + lines) * h * fade * floorCut * opacity, 1.0);
    }`,
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const tunnel = new THREE.Mesh(new THREE.CylinderGeometry(TUNNEL_R, TUNNEL_R, TUNNEL_LEN, 64, 1, true), tunnelMat);
tunnel.rotation.x = Math.PI / 2;
tunnel.position.set(0, 4.2, TUNNEL_Z0 + TUNNEL_LEN / 2);
tunnel.visible = false;
scene.add(tunnel);

// Ceiling grid: a laser grid drawn across the open space above the trusses, drifting slowly.
const gridMat = new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Color() }, opacity: { value: 0 }, time: fxTime },
  vertexShader: `varying vec3 vWorld; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `uniform vec3 color; uniform float opacity; uniform float time; varying vec3 vWorld;
    ${NOISE_GLSL}
    void main() {
      vec2 p = vWorld.xz * 0.5 + vec2(time * 0.15, -time * 0.1);
      vec2 g = abs(fract(p) - 0.5);
      float line = pow(1.0 - min(g.x, g.y) * 2.0, 40.0);
      float h = 0.4 + 1.0 * haze(vWorld * 0.4, time);
      float edge = smoothstep(19.0, 14.0, abs(vWorld.x)) * smoothstep(-8.0, -3.0, vWorld.z) * smoothstep(21.0, 16.0, vWorld.z);
      gl_FragColor = vec4(color * line * h * edge * opacity, 1.0);
    }`,
  transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
});
const grid = new THREE.Mesh(new THREE.PlaneGeometry(room.maxX - room.minX, room.maxZ - room.minZ + 4), gridMat);
grid.rotation.x = Math.PI / 2;
grid.position.set(0, H - 1.6, CZ);
grid.visible = false;
scene.add(grid);

// Scanners: lasers low on the stage edge, sweeping fast across the crowd like lighthouses.
const scanners = [];
for (let i = 0; i < 8; i++) scanners.push(makeLaser(laserGroup));
function updateScanners(tt, beat, alpha, colorFn) {
  scanners.forEach((l, i) => {
    const x = -8 + (i / 7) * 16;
    l.from.set(x, stageH + 0.9, stage.maxZ + 0.3);
    const ang = Math.sin(tt * 2.2 + i * 0.8) * 1.1 + (i % 2 ? 0.25 : -0.25);
    const dist = 40;
    l.to.set(x + Math.sin(ang) * dist, 1.6 + 0.6 * Math.sin(beat * Math.PI + i), stage.maxZ + Math.cos(ang) * dist);
    l.to.x = THREE.MathUtils.clamp(l.to.x, room.minX - 0.9, room.maxX + 0.9);
    l.to.z = Math.min(l.to.z, room.maxZ + 0.9);
    aimLaser(l, colorFn(i), alpha);
  });
}

// Blinders: big white lamps on the front truss that blast the crowd.
const blinders = [];
for (let i = 0; i < 8; i++) {
  const s = glowSprite(3.2);
  s.position.set(-10.5 + i * 3, TRUSS_Y - 0.45, -4.2);
  blinders.push(s);
  projector(s.position.x, TRUSS_Y - 0.55, -4.4);
}

// Confetti: a burst of paper falling from the trusses and fluttering down.
const CONFETTI_N = lowPower ? 350 : 900;
const confettiPos = new Float32Array(CONFETTI_N * 3);
const confettiCol = new Float32Array(CONFETTI_N * 3);
const confettiVel = new Float32Array(CONFETTI_N * 3);
const confettiGeo = new THREE.BufferGeometry();
confettiGeo.setAttribute('position', new THREE.BufferAttribute(confettiPos, 3));
confettiGeo.setAttribute('color', new THREE.BufferAttribute(confettiCol, 3));
const confettiTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(3, 5, 10, 6);
  return canvasTexture(c);
})();
const confetti = new THREE.Points(confettiGeo, new THREE.PointsMaterial({
  size: 0.16, map: confettiTex, vertexColors: true, transparent: true, alphaTest: 0.3, depthWrite: false, fog: false,
}));
confetti.visible = false;
confetti.frustumCulled = false;
scene.add(confetti);
let confettiShot = 0;
function fireConfetti() {
  const a = new THREE.Color(lights.color), b = new THREE.Color(lights.color2), w = new THREE.Color(0xffffff);
  for (let i = 0; i < CONFETTI_N; i++) {
    confettiPos[i * 3] = (Math.random() - 0.5) * 30;
    confettiPos[i * 3 + 1] = TRUSS_Y - 0.3 + Math.random() * 1.5;
    confettiPos[i * 3 + 2] = -3 + Math.random() * 20;
    confettiVel[i * 3] = (Math.random() - 0.5) * 3;
    confettiVel[i * 3 + 1] = 1 + Math.random() * 3; // a little pop upward first
    confettiVel[i * 3 + 2] = (Math.random() - 0.5) * 3;
    const c = [a, b, w][i % 3];
    confettiCol[i * 3] = c.r; confettiCol[i * 3 + 1] = c.g; confettiCol[i * 3 + 2] = c.b;
  }
  confettiGeo.attributes.color.needsUpdate = true;
  confetti.visible = true;
}
function updateConfetti(t, dt) {
  if (lights.confetti && lights.confetti !== confettiShot) {
    confettiShot = lights.confetti;
    if (serverNow() - lights.confetti < 3000) fireConfetti();
  }
  if (!confetti.visible) return;
  let alive = false;
  for (let i = 0; i < CONFETTI_N; i++) {
    const k = i * 3;
    if (confettiPos[k + 1] <= 0.02) continue;
    alive = true;
    confettiVel[k + 1] = Math.max(confettiVel[k + 1] - 6 * dt, -1.1); // paper falls slowly
    confettiVel[k] *= 0.99; confettiVel[k + 2] *= 0.99;
    confettiPos[k] += (confettiVel[k] + Math.sin(t * 3 + i) * 0.6) * dt; // flutter
    confettiPos[k + 1] = Math.max(0.02, confettiPos[k + 1] + confettiVel[k + 1] * dt);
    confettiPos[k + 2] += (confettiVel[k + 2] + Math.cos(t * 2.6 + i) * 0.6) * dt;
  }
  confettiGeo.attributes.position.needsUpdate = true;
  // Confetti stays on the floor for a while, then disappears.
  if (!alive && serverNow() - confettiShot > 20000) confetti.visible = false;
}

// Wet-look floor: a faint, rippled reflection of the room, lasers and people (computers only).
let wetFloor = null;
if (!lowPower) {
  wetFloor = new Reflector(new THREE.PlaneGeometry(W, D), {
    textureWidth: Math.round(innerWidth * 0.5), textureHeight: Math.round(innerHeight * 0.5), clipBias: 0.003,
    shader: {
      uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, time: fxTime },
      vertexShader: `
        uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWorld;
        void main() {
          vUv = textureMatrix * vec4(position, 1.0);
          vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform sampler2D tDiffuse; uniform float time; varying vec4 vUv; varying vec3 vWorld;
        ${NOISE_GLSL}
        void main() {
          vec4 uv = vUv;
          vec2 n = vec2(noise3(vec3(vWorld.xz * 0.7, time * 0.15)), noise3(vec3(vWorld.zx * 0.7 + 7.0, time * 0.15))) - 0.5;
          uv.xy += n * 0.012 * uv.w;
          vec3 r = texture2DProj(tDiffuse, uv).rgb;
          float streak = 0.75 + 0.5 * noise3(vec3(vWorld.x * 0.6, vWorld.z * 4.0, 1.0));
          // Fade it out right around you, so beams passing close to the camera don't mirror as big streaks.
          float near = smoothstep(4.0, 11.0, distance(vWorld, cameraPosition));
          gl_FragColor = vec4(r * 0.28 * streak * near, 1.0);
        }`,
    },
  });
  wetFloor.material.transparent = true;
  wetFloor.material.blending = THREE.AdditiveBlending;
  wetFloor.material.depthWrite = false;
  wetFloor.rotation.x = -Math.PI / 2;
  wetFloor.position.set(CX, 0.05, CZ);
  scene.add(wetFloor);
}

const WHITE = new THREE.Color(0xffffff);
const mainColor = new THREE.Color(lights.color);
const tmpColor = new THREE.Color();
let reduceFlash = store.get('club.reduceFlash') === '1';
function lightsState(beat) {
  const dropAge = lights.drop ? ((serverNow() - lights.drop) / 60000) * lights.bpm : Infinity;
  const dropping = dropAge >= 0 && dropAge < DROP_BEATS;
  return { dropping, dropAge };
}
// Auto pilot: everyone works out the same look from the shared beat, so no messages are needed.
const AUTO_LOOKS = ['crossfire', 'sweep', 'sky', 'tunnel', 'rainbow', 'scanner', 'grid', 'wash'];
const AUTO_BEAMS = ['fan', 'pyramid', 'circle', 'sunburst', 'wave', 'chase', 'random', 'down'];
function effectiveLook(beat) { return lights.auto ? AUTO_LOOKS[Math.floor(beat / 32) % AUTO_LOOKS.length] : lights.look; }
function effectiveBeams(beat) { return lights.auto ? AUTO_BEAMS[Math.floor(beat / 16) % AUTO_BEAMS.length] : lights.beams; }
// Color modes: one color, two alternating on the beat, a rainbow cycle, or the two colors chasing down each row.
const color2 = new THREE.Color();
const chaseA = new THREE.Color(), chaseB = new THREE.Color();
function setModeColor(target, base, beat) {
  color2.set(lights.color2 || '#29e7ff');
  switch (lights.colorMode) {
    case 'alternate': return target.copy(Math.floor(beat) % 2 ? color2 : base);
    case 'rainbow': return target.setHSL((beat / 16) % 1, 1, 0.55);
    default: return target.copy(base);
  }
}
// Color for fixture number i in a row (only differs from the main color in chase mode).
function fixtureColor(i, base, beat) {
  if (lights.colorMode !== 'chase') return base;
  return (i + Math.floor(beat * 2)) % 2 ? chaseB.copy(color2) : chaseA.copy(base);
}
let hazeK = 1;
function updateLights(t, beat, pulse) {
  setModeColor(mainColor, tmpColor.set(lights.color), beat);
  const { dropping } = lightsState(beat);
  const look = effectiveLook(beat);
  const sp = lights.speed;
  const tt = t * sp;
  fxTime.value = t;
  // Build-up: 8 beats of strobe that gets faster and faster, then the drop (the server schedules it).
  const buildAge = lights.buildup ? ((serverNow() - lights.buildup) / 60000) * lights.bpm : Infinity;
  const building = buildAge >= 0 && buildAge < 8;
  // Strobe flashes on every 8th note. "Reduce flashing" turns it into a gentle pulse.
  const strobeOn = lights.strobe || dropping || building;
  const rate = building ? Math.pow(2, 1 + Math.floor(buildAge / 2)) : 2; // 8ths, 16ths, 32nds...
  let flash = strobeOn ? (reduceFlash ? 0.4 + 0.6 * pulse : ((beat * rate) % 1 < 0.3 ? 1 : 0.12)) : 1;
  const blackout = look === 'blackout' && !dropping;
  flash *= (lights.master ?? 1) * (blackout ? 0 : 1);
  hazeK = 0.4 + 1.2 * (lights.haze ?? 0.5);

  // Wide beams
  beams.forEach((b, i) => {
    b.rotation.z = Math.sin(tt * 0.7 + i) * 0.6;
    b.rotation.x = Math.cos(tt * 0.5 + i * 1.3) * 0.5;
    const c = look === 'rainbow' && !dropping ? b.userData.rainbow : mainColor;
    b.material.color.copy(c);
    let o = look === 'wash' ? 0.14 + pulse * 0.1 : look === 'rainbow' ? 0.06 + pulse * 0.1 : 0.03 + pulse * 0.05;
    if (dropping) o = 0.16 + pulse * 0.12;
    b.material.opacity = o * flash;
  });
  spots.forEach((l, i) => {
    l.position.x = Math.sin(tt * 0.6 + i * 2.1) * 14;
    l.position.z = 6 + Math.cos(tt * 0.4 + i) * 8;
    l.color.copy(look === 'rainbow' && !dropping ? l.userData.rainbow : mainColor);
    l.intensity = (15 + pulse * 35) * flash;
  });

  // Room flood: the haze and the room take on the color in a wash or a drop.
  const floodAmt = dropping ? 0.75 + pulse * 0.25 : look === 'wash' ? 0.35 + pulse * 0.15 : 0;
  // Blinders: a white blast that fades over a beat and a half.
  const blAge = lights.blinder ? ((serverNow() - lights.blinder) / 60000) * lights.bpm : Infinity;
  const blind = blAge >= 0 && blAge < 1.5 ? Math.pow(1 - blAge / 1.5, 2) * (reduceFlash ? 0.4 : 1) * (lights.master ?? 1) : 0;
  for (const s of blinders) { s.visible = blind > 0.01; s.material.opacity = blind; }
  flood.color.copy(mainColor).lerp(WHITE, blind);
  flood.intensity = floodAmt * 60 * flash + blind * 120;
  tmpColor.copy(mainColor).multiplyScalar(floodAmt * 0.3 * flash).addScalar(blind * 0.25);
  scene.fog.color.copy(BASE_FOG).add(tmpColor);
  // Thicker haze when flooded (and with the haze slider up), so the whole room glows in the color.
  const hz = lights.haze ?? 0.5;
  scene.fog.near = Math.max(2, 34 - hz * 16 - floodAmt * 22);
  scene.fog.far = 85 - hz * 30 - floodAmt * 25;
  hemi.color.copy(HEMI_SKY).lerp(mainColor, Math.min(1, floodAmt)).lerp(WHITE, blind);
  hemi.intensity = (0.5 + floodAmt * 0.8 * flash) * (blackout ? 0.3 : 1) + blind * 3;

  // Crossfire lasers (white): on in the crossfire look and during drops.
  const crossAlpha = (look === 'crossfire' ? 0.45 + pulse * 0.3 : 0) || (dropping ? 0.6 : 0);
  cross.forEach((l, i) => {
    const left = i % 2 === 0;
    const row = Math.floor(i / 2);
    const zFrom = -4 + (row / 13) * 23;
    const sx = left ? room.minX + 0.4 : room.maxX - 0.4;
    l.from.set(sx, TRUSS_Y - 0.3, zFrom);
    // Each laser sweeps up and down and side to side, so the lines keep crossing.
    const swing = Math.sin(tt * 0.9 + row * 0.7 + (left ? 0 : 1.7));
    l.to.set(left ? room.maxX + 0.9 : room.minX - 0.9, 5 + swing * 2.2, zFrom + Math.cos(tt * 0.6 + row) * 9);
    aimLaser(l, WHITE, crossAlpha * flash * hazeK);
  });

  // Fan lasers (main color, or rainbow): on in sweep and rainbow looks and during drops.
  const fanAlpha = look === 'sweep' ? 0.85 : look === 'rainbow' ? 0.35 : 0;
  const fanA = dropping ? 0.7 : fanAlpha * 0.8;
  fan.forEach((l, i) => {
    const k = i / (fan.length - 1) - 0.5; // -0.5 .. 0.5 across the fan
    l.from.set(0, TRUSS_Y - 0.3, -4.4);
    // The fan opens and closes and tilts down over the crowd, landing on the floor and side walls.
    const open = 0.55 + 0.45 * Math.sin(tt * 0.8);
    const tx = k * 60 * open;
    l.to.set(THREE.MathUtils.clamp(tx, room.minX - 0.9, room.maxX + 0.9), Math.abs(tx) > room.maxX ? 2 + Math.sin(tt + k * 3) : 0.05,
      9 + 7 * Math.sin(tt * 0.6 + k * 2.5));
    const c = look === 'rainbow' && !dropping ? palette[i % palette.length] : fixtureColor(i, mainColor, beat);
    aimLaser(l, c, fanA * (0.7 + 0.3 * pulse) * flash * hazeK);
  });
  updateBeams(tt, beat, pulse, flash, dropping);
  // Tunnel, ceiling grid and scanners
  const tunnelA = look === 'tunnel' ? 0.9 : 0;
  tunnel.visible = tunnelA * flash > 0.01;
  tunnelMat.uniforms.color.value.copy(mainColor);
  tunnelMat.uniforms.opacity.value = tunnelA * flash * hazeK * (0.7 + 0.3 * pulse);
  tunnelMat.uniforms.beat.value = beat * sp;
  const gridA = look === 'grid' ? 1 : dropping ? 0.5 : 0;
  grid.visible = gridA * flash > 0.01;
  gridMat.uniforms.color.value.copy(look === 'rainbow' ? WHITE : mainColor);
  gridMat.uniforms.opacity.value = gridA * flash * hazeK * (0.6 + 0.4 * pulse);
  updateScanners(tt, beat, (look === 'scanner' ? 0.85 : 0) * flash * hazeK, (i) => fixtureColor(i, mainColor, beat));
  // Liquid sky sheet
  const skyA = look === 'sky' ? 0.85 + pulse * 0.15 : dropping ? 0.5 : 0;
  sky.visible = skyLens.visible = skyA * flash > 0.01;
  skyMat.uniforms.color.value.copy(look === 'rainbow' ? WHITE : mainColor);
  skyMat.uniforms.opacity.value = skyA * flash * hazeK;
  skyLens.material.color.copy(mainColor).lerp(WHITE, 0.5);
  skyLens.material.opacity = Math.min(1, skyA * 1.4 * flash);
  return { dropping, floodAmt, flash, look, blackout };
}

// ---------------------------------------------------------------- avatars
const avatars = new Map();
const bodyGeo = new THREE.CapsuleGeometry(0.35, 0.7, 6, 16);
const eyeGeo = new THREE.BoxGeometry(0.12, 0.028, 0.02);
const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
const phonesGeo = new THREE.TorusGeometry(0.38, 0.045, 8, 24, Math.PI);
const cupGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.1, 16);
const ringGeo = new THREE.PlaneGeometry(1.5, 1.5);
const ringTex = canvasTexture(ringSigilCanvas());
const emoteTextures = new Map();
const torsos = []; // for clicking on people

function textSprite(text, { color = '#f2f4f8', size = 44, border = 'rgba(255,255,255,.22)' } = {}) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = `600 ${size}px ${FONT}`;
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 36;
  c.width = w; c.height = size + 26;
  ctx.font = font;
  ctx.fillStyle = 'rgba(4,4,6,.72)';
  ctx.strokeStyle = border;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(2, 2, c.width - 4, c.height - 4, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(text, c.width / 2, c.height / 2 + 2);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTexture(c), depthWrite: false, fog: false }));
  const k = 0.3 / c.height * (size / 44);
  s.scale.set(c.width * k, c.height * k, 1);
  return s;
}

function emojiTexture(e) {
  if (!emoteTextures.has(e)) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    ctx.font = '96px system-ui, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(e, 64, 72);
    emoteTextures.set(e, canvasTexture(c));
  }
  return emoteTextures.get(e);
}

// 7TV / FrankerFaceZ / BetterTTV emotes. The server loads the channel's list; images come from each service.
// Animated ones are kept playing in a hidden spot on the page and copied into their texture while on screen.
let extEmotes = new Map(); // name -> { n, u, a, s, g }
const extTextures = new Map(); // name -> { tex, img, ctx, live }
const emoteHolder = document.createElement('div');
emoteHolder.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0.01;pointer-events:none;';
document.body.append(emoteHolder);
function extTexture(name) {
  const e = extEmotes.get(name);
  if (!e) return null;
  if (!extTextures.has(name)) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    const entry = { tex: canvasTexture(c), img, ctx, live: 0, animated: e.a };
    img.onload = () => drawExt(entry);
    img.src = e.u;
    if (e.a) emoteHolder.append(img);
    extTextures.set(name, entry);
  }
  return extTextures.get(name);
}
function drawExt(entry) {
  const { img, ctx } = entry;
  if (!img.naturalWidth) return;
  const k = Math.min(128 / img.naturalWidth, 128 / img.naturalHeight);
  const w = img.naturalWidth * k, h = img.naturalHeight * k;
  ctx.clearRect(0, 0, 128, 128);
  ctx.drawImage(img, (128 - w) / 2, (128 - h) / 2, w, h);
  entry.tex.needsUpdate = true;
}
function tickAnimatedEmotes() {
  for (const entry of extTextures.values()) if (entry.animated && entry.live > 0) drawExt(entry);
}
fetch('/emotes.json').then((r) => r.json()).then(({ emotes }) => {
  extEmotes = new Map(emotes.map((e) => [e.n, e]));
  renderEmotePicker();
}).catch(() => {});

class Avatar {
  constructor(p) {
    this.id = p.id;
    this.name = p.name;
    this.isDj = p.isDj;
    this.stage = p.stage; this.vip = p.vip; this.lights = !!p.lights;
    this.x = this.tx = p.x; this.z = this.tz = p.z; this.ry = this.try = p.ry;
    this.dance = p.dance;
    this.phase = Math.random() * 10;
    this.floats = [];

    this.root = new THREE.Group();
    this.body = new THREE.Group();
    this.root.add(this.body);
    // Everyone starts as black chrome. Colors and effects are meant to be unlocked later.
    this.torso = new THREE.Mesh(bodyGeo, blackChrome);
    this.torso.position.y = 0.7;
    this.torso.userData.id = p.id;
    this.body.add(this.torso);
    torsos.push(this.torso);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(0.13 * s, 1.15, 0.335);
      eye.rotation.z = -0.25 * s;
      this.body.add(eye);
    }
    if (p.isDj) {
      const phones = new THREE.Mesh(phonesGeo, frameMat);
      phones.position.y = 1.15;
      this.body.add(phones);
      for (const s of [-1, 1]) {
        const cup = new THREE.Mesh(cupGeo, frameMat);
        cup.rotation.z = Math.PI / 2;
        cup.position.set(0.38 * s, 1.12, 0);
        this.body.add(cup);
      }
    }
    if (p.id === me?.id) {
      // A sigil under your own avatar so you can find yourself in a crowd.
      this.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ map: ringTex, transparent: true, opacity: 0.75, depthWrite: false }));
      this.ring.rotation.x = -Math.PI / 2;
      this.ring.position.y = 0.05;
      this.root.add(this.ring);
    }
    this.makeLabel();
    scene.add(this.root);
  }
  makeLabel() {
    if (this.label) {
      this.root.remove(this.label);
      this.label.material.map.dispose();
      this.label.material.dispose();
    }
    this.label = this.isDj
      ? textSprite(`🎧 ${this.name}`, { border: '#ff2a4d' })
      : textSprite(this.vip ? `${this.name} ✦` : this.name, { border: this.vip ? '#e6e9f0' : 'rgba(255,255,255,.22)' });
    this.label.position.y = 1.85;
    this.root.add(this.label);
  }
  setPerms(stageOk, vipOk, lightsOk) {
    const changed = this.vip !== vipOk;
    this.stage = stageOk; this.vip = vipOk; this.lights = !!lightsOk;
    if (changed) this.makeLabel();
  }
  setDance(d) { this.dance = d; }
  emote(e) {
    const ext = config.emotes.includes(e) ? null : extTexture(e);
    if (!ext && !config.emotes.includes(e)) return;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: ext ? ext.tex : emojiTexture(e), transparent: true, depthWrite: false, fog: false }));
    s.scale.setScalar(ext ? 0.85 : 0.7);
    s.position.set((Math.random() - 0.5) * 0.4, 2.2, 0);
    this.root.add(s);
    if (ext) ext.live++;
    this.floats.push({ s, born: clock.elapsedTime, ext });
    if (this.floats.length > 6) this.removeFloat(this.floats.shift());
  }
  removeFloat(f) { this.root.remove(f.s); f.s.material.dispose(); if (f.ext) f.ext.live--; }
  update(t, dt) {
    if (this.id !== me?.id) {
      const k = 1 - Math.exp(-dt * 12);
      this.x += (this.tx - this.x) * k;
      this.z += (this.tz - this.z) * k;
      let d = this.try - this.ry;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.ry += d * k;
    }
    this.root.position.set(this.x, stageHeightAt(this.x, this.z), this.z);
    this.root.rotation.y = this.ry;
    if (this.ring) this.ring.rotation.z = t * 0.4 - this.ry;
    // Fade name tags that are right in front of the camera so they don't cover the view.
    const camDistance = camera.position.distanceTo(this.root.position);
    this.label.material.opacity = THREE.MathUtils.clamp((camDistance - 3) / 3, 0, 1);

    // Dances
    const beat = currentBeat();
    const b = this.body;
    b.position.set(0, 0, 0); b.rotation.set(0, 0, 0); b.scale.set(1, 1, 1);
    switch (this.dance) {
      case 'bounce': {
        const v = Math.abs(Math.sin(beat * Math.PI));
        b.position.y = v * 0.25;
        b.scale.set(1 + (1 - v) * 0.08, 1 - (1 - v) * 0.1, 1 + (1 - v) * 0.08);
        break;
      }
      case 'spin': b.rotation.y = (beat * Math.PI) / 2; b.position.y = Math.abs(Math.sin(beat * Math.PI)) * 0.1; break;
      case 'sway': b.rotation.z = Math.sin(beat * Math.PI) * 0.25; b.position.x = Math.sin(beat * Math.PI) * 0.1; break;
      case 'jump': b.position.y = Math.max(0, Math.sin(beat * Math.PI / 2)) * 0.8; break;
      default: b.position.y = Math.sin(t * 2 + this.phase) * 0.02;
    }

    for (let i = this.floats.length - 1; i >= 0; i--) {
      const f = this.floats[i];
      const age = t - f.born;
      if (age > 1.8) { this.removeFloat(f); this.floats.splice(i, 1); continue; }
      f.s.position.y = 2.2 + age * 1.1;
      f.s.material.opacity = 1 - Math.max(0, age - 1.1) / 0.7;
    }
  }
  dispose() {
    scene.remove(this.root);
    torsos.splice(torsos.indexOf(this.torso), 1);
    this.label.material.map.dispose();
    this.label.material.dispose();
    this.ring?.material.dispose();
    for (const f of this.floats) { f.s.material.dispose(); if (f.ext) f.ext.live--; }
  }
}

function addAvatar(p) {
  if (avatars.has(p.id)) return;
  avatars.set(p.id, new Avatar(p));
  updateCount();
}

// Where someone may stand. Same rules as canStand() in server.js.
const inBox = (b, x, z) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
function onStage(x, z) {
  return inBox(room, x, z) && x > stage.minX - 0.5 && x < stage.maxX + 0.5 && z < stage.maxZ + 0.5;
}
function canStand(x, z, p) {
  if (onStage(x, z)) return !!p.stage;
  if (inBox(room, x, z)) return true;
  if (inBox(door, x, z) || inBox(vip, x, z)) return !!p.vip;
  return false;
}
function stageHeightAt(x, z) { return onStage(x, z) ? stageH : 0; }
const inGreenRoom = (z) => z < BACK_Z - 0.3;

// ---------------------------------------------------------------- DJ tools
// The DJ can click anyone (or open the crowd list) to invite them on stage or into the green room.
let djMenuFor = null;
function grant(id, perm, on) { send({ t: 'grant', id, perm, on }); }
function openDjMenu(id) {
  const a = avatars.get(id);
  if (!a || !me?.isDj || a.isDj) return closeDjMenu();
  djMenuFor = id;
  $('djName').textContent = a.name;
  $('djStage').textContent = a.stage ? 'Remove from stage' : 'Invite on stage';
  $('djVip').textContent = a.vip ? 'Remove from green room' : 'Let into green room';
  $('djStage').classList.toggle('on', a.stage);
  $('djVip').classList.toggle('on', a.vip);
  $('djLights').textContent = a.lights ? 'Take back the lights' : 'Hand over the lights';
  $('djLights').classList.toggle('on', a.lights);
  $('djMenu').hidden = false;
}
function closeDjMenu() { djMenuFor = null; $('djMenu').hidden = true; }
$('djStage').onclick = () => { const a = avatars.get(djMenuFor); if (a) grant(a.id, 'stage', !a.stage); };
$('djVip').onclick = () => { const a = avatars.get(djMenuFor); if (a) grant(a.id, 'vip', !a.vip); };
$('djLights').onclick = () => { const a = avatars.get(djMenuFor); if (a) grant(a.id, 'lights', !a.lights); };
$('djClose').onclick = closeDjMenu;

$('crowdBtn').onclick = () => { $('crowd').hidden = !$('crowd').hidden; renderCrowd(); };
$('crowdClose').onclick = () => { $('crowd').hidden = true; };
$('crowdSearch').oninput = () => renderCrowd();
function renderCrowd() {
  if ($('crowd').hidden || !me?.isDj) return;
  const q = $('crowdSearch').value.trim().toLowerCase();
  const people = [...avatars.values()]
    .filter((a) => !a.isDj && a.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const list = $('crowdList');
  list.replaceChildren();
  if (!people.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = q ? 'Nobody by that name.' : 'Nobody else is here yet.';
    list.append(empty);
  }
  for (const a of people) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = a.name;
    const st = document.createElement('button');
    st.textContent = 'Stage';
    st.classList.toggle('on', a.stage);
    st.onclick = () => grant(a.id, 'stage', !a.stage);
    const vp = document.createElement('button');
    vp.textContent = 'VIP';
    vp.classList.toggle('on', a.vip);
    vp.onclick = () => grant(a.id, 'vip', !a.vip);
    const lt = document.createElement('button');
    lt.textContent = 'Lights';
    lt.classList.toggle('on', a.lights);
    lt.onclick = () => grant(a.id, 'lights', !a.lights);
    li.append(name, st, vp, lt);
    list.append(li);
  }
}

// ---------------------------------------------------------------- light desk
// The DJ, and anyone the DJ hands the lights to, runs the show from here. Changes go to the server,
// which sends the new state to everyone (including us), so every screen shows the same lights.
const LOOK_LABELS = { rainbow: 'Rainbow', crossfire: 'Crossfire', sweep: 'Laser fan', sky: 'Liquid sky', wash: 'Color wash', tunnel: 'Tunnel', scanner: 'Scanner', grid: 'Ceiling grid', blackout: 'Blackout' };
const SWATCHES = ['#ff2a4d', '#ff2bd6', '#9146ff', '#2b5bff', '#29e7ff', '#3dff8b', '#ffd12b', '#ffffff'];
const SPEEDS = [[0.5, 'Slow'], [1, 'Normal'], [2, 'Fast']];
function sendLights(change) { if (me?.lights) send({ t: 'lights', ...change }); }

for (const [look, label] of Object.entries(LOOK_LABELS)) {
  const b = document.createElement('button');
  b.className = 'desk-btn'; b.dataset.look = look; b.textContent = label;
  b.onclick = () => sendLights({ look });
  $('deskLooks').append(b);
}
for (const c of SWATCHES) {
  const b = document.createElement('button');
  b.className = 'swatch'; b.dataset.color = c; b.style.background = c; b.title = c;
  b.onclick = () => sendLights({ color: c });
  $('deskColors').insertBefore(b, $('deskPicker'));
}
const BEAM_LABELS = { off: 'Off', down: 'Down', fan: 'Fan', pyramid: 'Pyramid', sunburst: 'Sunburst', chase: 'Chase', circle: 'Circle', wave: 'Wave', random: 'Random' };
for (const [beams, label] of Object.entries(BEAM_LABELS)) {
  const b = document.createElement('button');
  b.className = 'desk-btn'; b.dataset.beams = beams; b.textContent = label;
  b.onclick = () => sendLights({ beams });
  $('deskBeams').append(b);
}
for (const c of ['#ffffff', '#cfe3ff', '#ffb347', '#ff2a4d', '#ff2bd6', '#9146ff', '#29e7ff', '#3dff8b']) {
  const b = document.createElement('button');
  b.className = 'swatch'; b.dataset.beamColor = c; b.style.background = c; b.title = c;
  b.onclick = () => sendLights({ beamColor: c });
  $('deskBeamColors').append(b);
}
for (const [speed, label] of SPEEDS) {
  const b = document.createElement('button');
  b.className = 'desk-btn'; b.dataset.speed = speed; b.textContent = label;
  b.onclick = () => sendLights({ speed });
  $('deskSpeed').append(b);
}
// Dragging around the color picker sends at most ~8 updates a second, always ending on the final color.
let pickTimer = 0, pickLast = 0;
$('deskPicker').oninput = () => {
  clearTimeout(pickTimer);
  const wait = Math.max(0, 130 - (performance.now() - pickLast));
  pickTimer = setTimeout(() => { pickLast = performance.now(); sendLights({ color: $('deskPicker').value }); }, wait);
};
$('deskStrobe').onclick = () => sendLights({ strobe: !lights.strobe });
// Second color, color modes, auto pilot, effects, sliders and saved scenes
for (const c of SWATCHES) {
  const b = document.createElement('button');
  b.className = 'swatch'; b.dataset.color2 = c; b.style.background = c; b.title = c;
  b.onclick = () => sendLights({ color2: c });
  $('deskColors2').append(b);
}
for (const [mode, label] of [['single', 'One color'], ['alternate', 'Alternate'], ['rainbow', 'Rainbow cycle'], ['chase', 'Color chase']]) {
  const b = document.createElement('button');
  b.className = 'desk-btn'; b.dataset.mode = mode; b.textContent = label;
  b.onclick = () => sendLights({ colorMode: mode });
  $('deskModes').append(b);
}
$('deskAuto').onclick = () => sendLights({ auto: !lights.auto });
$('deskBlinder').onclick = () => sendLights({ blinder: true });
$('deskBuild').onclick = () => sendLights({ buildup: true });
$('deskConfetti').onclick = () => sendLights({ confetti: true });
// Sliders send at most ~8 updates a second, always ending on where you let go.
function slider(id, key, toValue) {
  let timer = 0, last = 0;
  $(id).oninput = () => {
    clearTimeout(timer);
    const wait = Math.max(0, 130 - (performance.now() - last));
    timer = setTimeout(() => { last = performance.now(); sendLights({ [key]: toValue(Number($(id).value)) }); }, wait);
  };
}
slider('deskTilt', 'tilt', (v) => v / 100);
slider('deskMaster', 'master', (v) => v / 100);
slider('deskHaze', 'haze', (v) => v / 100);
let savingScene = false;
for (let i = 0; i < 8; i++) {
  const b = document.createElement('button');
  b.className = 'desk-btn scene'; b.dataset.scene = i; b.textContent = i + 1;
  b.onclick = () => {
    if (savingScene) { sendLights({ saveScene: i }); savingScene = false; toast(`Saved scene ${i + 1}`); renderDesk(); }
    else if (lights.scenes?.[i]) sendLights({ recallScene: i });
    else toast('Empty scene. Tap Save first, then a number.');
  };
  $('deskScenes').append(b);
}
$('deskSave').onclick = () => { savingScene = !savingScene; renderDesk(); };
$('deskDrop').onclick = () => sendLights({ drop: true });
$('deskBpm').onchange = () => {
  const bpm = Number($('deskBpm').value);
  if (bpm >= 60 && bpm <= 200) sendLights({ bpm });
  else $('deskBpm').value = lights.bpm;
};
// Tap along with the music: 4+ taps sets the tempo, and every tap lines the lights up with the beat.
let taps = [];
$('deskTap').onclick = () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  taps = taps.slice(-8);
  let bpm = lights.bpm;
  if (taps.length >= 4) bpm = Math.round((60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1))) * 10) / 10;
  if (bpm >= 60 && bpm <= 200) sendLights({ bpm, beat: true });
};
$('deskTrackForm').onsubmit = (e) => {
  e.preventDefault();
  sendLights({ track: $('deskTrack').value });
  $('deskTrack').blur();
};
$('lightsBtn').onclick = () => { $('desk').hidden = !$('desk').hidden; renderDesk(); };
$('deskClose').onclick = () => { $('desk').hidden = true; };

function renderDesk() {
  for (const b of $('deskLooks').children) b.classList.toggle('on', b.dataset.look === lights.look);
  for (const b of $('deskColors').querySelectorAll('.swatch')) b.classList.toggle('on', b.dataset.color === lights.color);
  for (const b of $('deskBeams').children) b.classList.toggle('on', b.dataset.beams === lights.beams);
  for (const b of $('deskBeamColors').children) b.classList.toggle('on', b.dataset.beamColor === lights.beamColor);
  for (const b of $('deskSpeed').children) b.classList.toggle('on', Number(b.dataset.speed) === lights.speed);
  $('deskStrobe').classList.toggle('on', lights.strobe);
  for (const b of $('deskColors2').children) b.classList.toggle('on', b.dataset.color2 === lights.color2);
  for (const b of $('deskModes').children) b.classList.toggle('on', b.dataset.mode === lights.colorMode);
  $('deskAuto').classList.toggle('on', !!lights.auto);
  $('deskAuto').textContent = lights.auto ? 'Auto pilot on' : 'Auto pilot';
  for (const b of $('deskScenes').querySelectorAll('.scene')) b.classList.toggle('filled', !!lights.scenes?.[b.dataset.scene]);
  $('deskSave').classList.toggle('on', savingScene);
  $('deskSave').textContent = savingScene ? 'Tap a number' : 'Save';
  for (const [id, key] of [['deskTilt', 'tilt'], ['deskMaster', 'master'], ['deskHaze', 'haze']]) {
    if (document.activeElement !== $(id)) $(id).value = Math.round((lights[key] ?? 0) * 100);
  }
  $('deskStrobe').textContent = lights.strobe ? 'Strobe on' : 'Strobe';
  if (document.activeElement !== $('deskPicker')) $('deskPicker').value = lights.color;
  if (document.activeElement !== $('deskBpm')) $('deskBpm').value = lights.bpm;
  if (document.activeElement !== $('deskTrack')) $('deskTrack').value = lights.track;
}
function renderNowPlaying() {
  const dj = [...avatars.values()].find((a) => a.isDj);
  $('nowPlaying').hidden = !lights.track;
  $('npDj').textContent = dj ? dj.name : config.channel || '';
  $('npTrack').textContent = lights.track;
  $('npBpm').textContent = `${lights.bpm} BPM`;
}
function setLights(l, now) {
  if (!l) return;
  if (now) clockOffset = now - Date.now();
  const newDrop = l.drop && l.drop !== lights.drop;
  lights = l;
  renderDesk();
  renderNowPlaying();
  if (newDrop && serverNow() - l.drop < 2000) toast('DROP');
}

// Anyone can turn hard strobe flashes into a gentle pulse, just for themselves.
function renderFlashBtn() { $('flashBtn').textContent = reduceFlash ? 'Flashing: gentle' : 'Flashing: full'; }
$('flashBtn').onclick = () => {
  reduceFlash = !reduceFlash;
  store.set('club.reduceFlash', reduceFlash ? '1' : '0');
  renderFlashBtn();
};
renderFlashBtn();

// ---------------------------------------------------------------- controls
const local = { x: 0, z: 8, ry: Math.PI };
let target = null; // where a tap/click asked us to walk
let camYaw = 0, camPitch = 0.26, camDist = 7.5;
const keys = new Set();
const joy = { x: 0, y: 0 };

const DANCE_LABELS = { none: 'Stand', bounce: 'Bounce', spin: 'Spin', sway: 'Sway', jump: 'Jump' };
const EMOTE_KEYS = ['q', 'e', 'r', 't', 'y', 'u', 'i', 'o'];
let myDance = 'none';
function setMyDance(d) {
  myDance = d;
  avatars.get(me?.id)?.setDance(d);
  send({ t: 'dance', d });
  for (const btn of $('dances').children) btn.classList.toggle('on', btn.dataset.d === d);
}
config.dances.forEach((d, i) => {
  const btn = document.createElement('button');
  btn.dataset.d = d;
  btn.textContent = `${DANCE_LABELS[d] || d}`;
  btn.title = `Key ${i + 1}`;
  btn.onclick = () => setMyDance(d);
  if (d === 'none') btn.classList.add('on');
  $('dances').append(btn);
});
let lastEmote = 0;
function sendEmote(e) {
  const now = performance.now();
  if (now - lastEmote < 300) return;
  lastEmote = now;
  send({ t: 'emote', e });
}
config.emotes.forEach((e, i) => {
  const btn = document.createElement('button');
  btn.textContent = e;
  btn.title = `Key ${EMOTE_KEYS[i]?.toUpperCase() || ''}`;
  btn.onclick = () => sendEmote(e);
  $('emotes').append(btn);
});
// The emote picker: the channel's 7TV / FFZ / BTTV emotes plus global ones, with search and recently used.
const RECENT_KEY = 'club.recentEmotes';
let recentEmotes = [];
try { recentEmotes = JSON.parse(store.get(RECENT_KEY) || '[]'); } catch {}
const moreBtn = document.createElement('button');
moreBtn.id = 'moreEmotes'; moreBtn.textContent = '+'; moreBtn.title = 'More emotes (7TV, FFZ, BTTV)';
moreBtn.hidden = true;
moreBtn.onclick = () => { $('emotePicker').hidden = !$('emotePicker').hidden; renderEmotePicker(); if (!$('emotePicker').hidden && !matchMedia('(pointer: coarse)').matches) $('emoteSearch').focus(); };
$('emotes').prepend(moreBtn); // first, so it's never scrolled out of sight on phones
$('emoteClose').onclick = () => { $('emotePicker').hidden = true; };
$('emoteSearch').oninput = () => renderEmotePicker();
function emoteButton(e) {
  const b = document.createElement('button');
  b.className = 'emote-pick'; b.title = `${e.n} (${{ '7tv': '7TV', ffz: 'FFZ', bttv: 'BTTV' }[e.s]})`;
  const img = document.createElement('img');
  img.loading = 'lazy'; img.alt = e.n; img.src = e.u;
  b.append(img);
  b.onclick = () => {
    sendEmote(e.n);
    recentEmotes = [e.n, ...recentEmotes.filter((n) => n !== e.n)].slice(0, 16);
    store.set(RECENT_KEY, JSON.stringify(recentEmotes));
  };
  return b;
}
function renderEmotePicker() {
  moreBtn.hidden = extEmotes.size === 0;
  if ($('emotePicker').hidden) return;
  const q = $('emoteSearch').value.trim().toLowerCase();
  const all = [...extEmotes.values()].filter((e) => !q || e.n.toLowerCase().includes(q));
  const groups = [
    ['Recent', q ? [] : recentEmotes.map((n) => extEmotes.get(n)).filter(Boolean)],
    ['Channel', all.filter((e) => !e.g)],
    ['Global', all.filter((e) => e.g)],
  ];
  const box = $('emoteGrid');
  box.replaceChildren();
  for (const [title, list] of groups) {
    if (!list.length) continue;
    const h = document.createElement('div');
    h.className = 'desk-label'; h.textContent = `${title} · ${list.length}`;
    const grid = document.createElement('div');
    grid.className = 'emote-grid';
    for (const e of list.slice(0, 300)) grid.append(emoteButton(e));
    box.append(h, grid);
  }
  if (!box.children.length) box.textContent = q ? 'No emotes by that name.' : 'No emotes yet.';
}

addEventListener('keydown', (e) => {
  if (!me || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { closeDjMenu(); $('crowd').hidden = true; $('desk').hidden = true; $('emotePicker').hidden = true; return; }
  keys.add(k);
  const n = Number(e.key);
  if (n >= 1 && n <= config.dances.length) setMyDance(config.dances[n - 1]);
  const ei = EMOTE_KEYS.indexOf(k);
  if (ei >= 0 && config.emotes[ei]) sendEmote(config.emotes[ei]);
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
addEventListener('blur', () => keys.clear());

// Drag to look around, tap/click the floor to walk there. The DJ can tap a person for options.
const raycaster = new THREE.Raycaster();
let drag = null;
canvas.addEventListener('pointerdown', (e) => {
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.moved += Math.abs(dx) + Math.abs(dy);
  drag.x = e.clientX; drag.y = e.clientY;
  if (drag.moved > 8) {
    camYaw -= dx * 0.006;
    camPitch = THREE.MathUtils.clamp(camPitch + dy * 0.004, -0.45, 1.2); // below 0 = looking up at the lights
  }
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  if (drag.moved <= 8 && me) {
    const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const person = me.isDj && raycaster.intersectObjects(torsos, false).find((h) => h.object.userData.id !== me.id);
    if (person) openDjMenu(person.object.userData.id);
    else {
      const hit = raycaster.intersectObjects([floor, floor.userData.extra, tileMesh, stageMesh])[0];
      if (hit) target = { x: hit.point.x, z: hit.point.z };
    }
  }
  drag = null;
});
canvas.addEventListener('wheel', (e) => {
  camDist = THREE.MathUtils.clamp(camDist + e.deltaY * 0.01, 3, 14);
}, { passive: true });

// Touch joystick
const joyEl = $('joystick'), stickEl = $('stick');
joyEl.addEventListener('pointerdown', (e) => { joyEl.setPointerCapture(e.pointerId); moveJoy(e); });
joyEl.addEventListener('pointermove', (e) => { if (joyEl.hasPointerCapture(e.pointerId)) moveJoy(e); });
joyEl.addEventListener('pointerup', () => { joy.x = joy.y = 0; stickEl.style.transform = ''; });
function moveJoy(e) {
  const r = joyEl.getBoundingClientRect();
  let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
  let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  joy.x = x; joy.y = y;
  stickEl.style.transform = `translate(${x * 35}px, ${y * 35}px)`;
}

const SPEED = 4.5;
let sendTimer = 0, lastSent = '', blockedHint = 0;
function updateLocal(dt) {
  let fx = 0, fz = 0;
  if (keys.has('w') || keys.has('arrowup')) fz -= 1;
  if (keys.has('s') || keys.has('arrowdown')) fz += 1;
  if (keys.has('a') || keys.has('arrowleft')) fx -= 1;
  if (keys.has('d') || keys.has('arrowright')) fx += 1;
  fx += joy.x; fz += joy.y;

  let dx = 0, dz = 0, speed = 0;
  if (fx || fz) {
    target = null;
    // Move relative to where the camera is looking.
    const s = Math.sin(camYaw), c = Math.cos(camYaw);
    dx = fx * c + fz * s;
    dz = -fx * s + fz * c;
    const len = Math.hypot(dx, dz);
    dx /= len; dz /= len;
    speed = SPEED * Math.min(1, len) * dt;
  } else if (target) {
    dx = target.x - local.x; dz = target.z - local.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.1) target = null;
    else { dx /= len; dz /= len; speed = Math.min(SPEED * dt, len); }
  }
  if (speed > 0) {
    let nx = local.x + dx * speed, nz = local.z + dz * speed;
    if (!canStand(nx, nz, me)) {
      // Slide along walls and the edge of places you're not allowed into.
      const blocked = onStage(nx, nz) || inBox(door, nx, nz);
      if (canStand(nx, local.z, me)) nz = local.z;
      else if (canStand(local.x, nz, me)) nx = local.x;
      else { nx = local.x; nz = local.z; target = null; }
      if (blocked && performance.now() - blockedHint > 6000) {
        blockedHint = performance.now();
        toast(onStage(local.x + dx, local.z + dz) ? 'The stage is invite only' : 'The green room is VIP only');
      }
      // A tap-to-walk keeps sliding along the edge, but gives up after a few seconds of being stuck.
      if (target && (target.stuck = (target.stuck || 0) + dt) > 3) target = null;
    }
    local.x = nx; local.z = nz;
    local.ry = Math.atan2(dx, dz);
  }
  const a = avatars.get(me.id);
  if (a) { a.x = local.x; a.z = local.z; a.ry = local.ry; }

  sendTimer += dt;
  if (sendTimer > 0.1) {
    sendTimer = 0;
    const key = `${local.x.toFixed(2)},${local.z.toFixed(2)},${local.ry.toFixed(2)}`;
    if (key !== lastSent) { lastSent = key; send({ t: 'move', x: local.x, z: local.z, ry: local.ry }); }
  }
}

// ---------------------------------------------------------------- render loop
const clock = new THREE.Clock();
const tileColor = new THREE.Color();
const palette = [0xff2bd6, 0x29e7ff, 0x9146ff, 0x3dff8b, 0xffd12b].map((c) => new THREE.Color(c));
const camTarget = new THREE.Vector3(0, 1.4, 8);
const followPoint = new THREE.Vector3();
let frameNo = 0;

function frame() {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  const beat = currentBeat();
  const pulse = Math.pow(1 - (beat % 1), 3);

  if (me) updateLocal(dt);
  for (const a of avatars.values()) a.update(t, dt);

  // Dance floor pattern changes every 4 beats
  const pattern = Math.floor(beat / 4) % 3;
  const show = updateLights(t, beat, pulse);
  updateConfetti(t, dt);
  const solidFloor = show.dropping || show.look === 'wash' || show.blackout;
  tiles.forEach(([x, z], i) => {
    if (solidFloor) {
      // One color everywhere, rippling out from the stage on the beat.
      const ring = (Math.hypot(x, z + 4) / 4 - beat * 2) % 1;
      tileColor.copy(mainColor).multiplyScalar((0.25 + 0.75 * Math.pow(1 - Math.abs(ring), 4)) * show.flash);
      return tileMesh.setColorAt(i, tileColor);
    }
    let v;
    if (pattern === 0) v = (Math.floor(beat) + (x + z) / TILE) % 5;
    else if (pattern === 1) v = (Math.floor(beat) + Math.floor(Math.hypot(x, z - 3) / TILE)) % 5;
    else v = ((x / TILE + z / TILE) & 1) ? Math.floor(beat) % 5 : (Math.floor(beat) + 2) % 5;
    const shade = (Math.abs(Math.floor(v)) + 5) % 5;
    if (show.look === 'rainbow') tileColor.copy(palette[shade]);
    else tileColor.copy(mainColor).multiplyScalar([1, 0.15, 0.55, 0.05, 0.3][shade]);
    tileColor.multiplyScalar((0.25 + pulse * 0.55) * show.flash);
    tileMesh.setColorAt(i, tileColor);
  });
  tileMesh.instanceColor.needsUpdate = true;

  decks.forEach((d) => (d.rotation.y += dt * 3.5));
  if ((frameNo++ & 1) === 0) { drawScreen(t, pulse); tickAnimatedEmotes(); }
  boothStripMat.color.setRGB(0.6 + pulse * 0.4, 0.08 + pulse * 0.1, 0.18 + pulse * 0.12);
  ropeMat.opacity = me?.vip ? 0.15 : 0.55 + pulse * 0.35;

  // Camera follows you (or slowly circles the room on the login screen).
  if (me) {
    followPoint.set(local.x, 2.3 + stageHeightAt(local.x, local.z), local.z);
    camTarget.lerp(followPoint, 1 - Math.exp(-dt * 8));
  } else {
    camYaw = Math.sin(t * 0.1) * 0.6;
    camTarget.set(0, 2.5, 4);
  }
  const dist = me ? camDist : 11;
  camera.position.set(
    camTarget.x + Math.sin(camYaw) * Math.cos(camPitch) * dist,
    camTarget.y + Math.sin(camPitch) * dist,
    camTarget.z + Math.cos(camYaw) * Math.cos(camPitch) * dist,
  );
  // Keep the camera inside whichever room you're in.
  const inside = me && inGreenRoom(local.z) ? VIP_BOX : { minX: room.minX - 0.6, maxX: room.maxX + 0.6, minZ: room.minZ - 0.6, maxZ: room.maxZ + 0.6 };
  const pad = me && inGreenRoom(local.z) ? 0.3 : 0;
  camera.position.x = THREE.MathUtils.clamp(camera.position.x, inside.minX + pad, inside.maxX - pad);
  camera.position.z = THREE.MathUtils.clamp(camera.position.z, inside.minZ + pad, inside.maxZ - pad);
  camera.position.y = THREE.MathUtils.clamp(camera.position.y, 0.4 + stageHeightAt(camera.position.x, camera.position.z), (me && inGreenRoom(local.z) ? VIP_H : H) - 0.4);
  camera.lookAt(camTarget);
  camera.updateMatrixWorld();
  placePlayer();

  if (composer) composer.render(); else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
if (!lowPower) {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.6, 0.4, 0.72);
  composer.addPass(bloom);
  // Glow adds color but must not fill in the see-through screen window.
  Object.assign(bloom.blendMaterial, {
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  });
  composer.addPass(new OutputPass());
  resize();
}
frame();
startTwitchPlayer();
startClubStream();
// Name tags are drawn with the club font; redraw them once it has loaded.
document.fonts.load(`600 44px ${FONT}`).then(() => {
  for (const a of avatars.values()) a.makeLabel();
}).catch(() => {});

// Logged in already (came back from Twitch, or refreshed the page)? Join straight away.
const savedToken = store.get(TOKEN_KEY, sessionStorage);
if (savedToken && config.clientId) connect({ token: savedToken });

// For automated testing only.
window.__club = { get lights() { return lights; }, extTextures, sendLights, get wetFloor() { return wetFloor; }, scene, avatars, local, get me() { return me; }, get videoLive() { return videoLive; }, get streamMode() { return streamMode; }, get clubVideo() { return clubVideo; }, grant, walkTo: (x, z) => (target = { x, z }), screen, THREE, setCam: (yaw, pitch, dist) => { camYaw = yaw; camPitch = pitch; camDist = dist; } };
