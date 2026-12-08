// Third-party Twitch emotes: 7TV, FrankerFaceZ and BetterTTV.
// Loads the channel's own emotes plus each service's global ones (all free, public lists, no login),
// and refreshes every 30 minutes. Each emote is { n: name, u: image address, a: animated, s: service, g: global }.
const MAX_EMOTES = 800;
const URLS = {
  ffzRoom: (login) => `https://api.frankerfacez.com/v1/room/${encodeURIComponent(login)}`,
  ffzGlobal: 'https://api.frankerfacez.com/v1/set/global',
  ivrUser: (login) => `https://api.ivr.fi/v2/twitch/user?login=${encodeURIComponent(login)}`,
  sevenUser: (id) => `https://7tv.io/v3/users/twitch/${id}`,
  sevenGlobal: 'https://7tv.io/v3/emote-sets/global',
  bttvUser: (id) => `https://api.betterttv.net/3/cached/users/twitch/${id}`,
  bttvGlobal: 'https://api.betterttv.net/3/cached/emotes/global',
};
const NAME = /^[\w:()!?.\-']{1,40}$/; // keep names safe to show and send around

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'super-loner-club' } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

function fromFfzSets(sets, global) {
  const out = [];
  for (const set of Object.values(sets || {})) {
    for (const e of set.emoticons || []) {
      const anim = e.animated && (e.animated['2'] || e.animated['1']);
      const still = e.urls && (e.urls['2'] || e.urls['1']);
      const u = anim || still;
      if (u) out.push({ n: e.name, u: u.startsWith('//') ? 'https:' + u : u, a: !!anim, s: 'ffz', g: global });
    }
  }
  return out;
}
function fromSeven(emotes, global) {
  return (emotes || []).flatMap((e) => {
    const host = e.data?.host?.url;
    if (!host) return [];
    return [{ n: e.name, u: (host.startsWith('//') ? 'https:' + host : host) + '/2x.webp', a: !!e.data.animated, s: '7tv', g: global }];
  });
}
function fromBttv(emotes, global) {
  return (emotes || []).map((e) => ({ n: e.code, u: `https://cdn.betterttv.net/emote/${e.id}/2x.webp`, a: !!e.animated, s: 'bttv', g: global }));
}

async function loadEmotes(login, knownId) {
  const room = await getJson(URLS.ffzRoom(login));
  let id = knownId || room?.room?.twitch_id;
  if (!id) id = (await getJson(URLS.ivrUser(login)))?.[0]?.id;
  const [seven, sevenG, bttv, bttvG, ffzG] = await Promise.all([
    id ? getJson(URLS.sevenUser(id)) : null,
    getJson(URLS.sevenGlobal),
    id ? getJson(URLS.bttvUser(id)) : null,
    getJson(URLS.bttvGlobal),
    getJson(URLS.ffzGlobal),
  ]);
  const ffzGlobalSets = {};
  for (const sid of ffzG?.default_sets || []) if (ffzG.sets?.[sid]) ffzGlobalSets[sid] = ffzG.sets[sid];
  // Channel emotes first; when two share a name, the first one wins (7TV, then BTTV, then FFZ).
  const all = [
    ...fromSeven(seven?.emote_set?.emotes, false),
    ...fromBttv([...(bttv?.channelEmotes || []), ...(bttv?.sharedEmotes || [])], false),
    ...fromFfzSets(room?.sets, false),
    ...fromSeven(sevenG?.emotes, true),
    ...fromBttv(Array.isArray(bttvG) ? bttvG : [], true),
    ...fromFfzSets(ffzGlobalSets, true),
  ];
  const seen = new Set();
  const list = [];
  for (const e of all) {
    if (!NAME.test(e.n) || seen.has(e.n) || !/^https:\/\//.test(e.u)) continue;
    seen.add(e.n);
    list.push(e);
    if (list.length >= MAX_EMOTES) break;
  }
  return { list, twitchId: id || null, counts: { channel: list.filter((e) => !e.g).length, global: list.filter((e) => e.g).length } };
}

module.exports = { loadEmotes, URLS };
