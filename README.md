# Super Loner Club

A 3D virtual club that runs in the browser. Viewers click a link in Twitch chat, log in with Twitch, and walk around a dance floor as a little avatar with their name over their head. The DJ (you) stands behind the booth, and your live Twitch stream plays on the big screen behind you.

- Walk with WASD / arrow keys, or tap the floor. Phones get an on-screen joystick.
- Drag to look around, scroll to zoom.
- Dances: Stand, Bounce, Spin, Sway, Jump (keys 1-5).
- Emotes float above your head: 🔥 ❤️ 🙌 😂 🎉 💯 👏 🕺 (keys Q E R T Y U I O).
- Up to 100 people at once (change with `MAX_PLAYERS`).
- When you log in with the Twitch account that matches `TWITCH_CHANNEL`, you appear behind the booth wearing headphones, with a red-outlined name.
- Only the DJ and people the DJ invites can stand on the stage.
- Behind the back wall is a green room / VIP lounge, through the door to the right of the screen. Only people the DJ lets in can enter.
- **DJ tools:** tap anyone to invite them on stage or into the green room (or take it back), or press **Crowd** for a searchable list of everyone. Access lasts until they leave.
- Look: dark Y2K / cyber sigilism. Everyone is black chrome for now; colors and effects are meant to be unlocked later.

## Settings

The server reads these settings (called environment variables):

| Setting | What it is | Example |
| --- | --- | --- |
| `TWITCH_CHANNEL` | Your Twitch channel name. Already set to `we_love_super`, so you can skip it | `we_love_super` |
| `TWITCH_CLIENT_ID` | From your Twitch app (step 1 below) | `abc123...` |
| `MAX_PLAYERS` | Room limit, default 100 | `100` |
| `ALLOW_GUESTS` | Optional. Guests can join without Twitch unless this is `false` | `false` |
| `TWITCH_CHANNEL_ID` | Optional. Your numeric Twitch ID, for 7TV and BTTV emotes. Found automatically, so you rarely need it | `123456789` |
| `STREAM_URL` | The club's own copy of your stream, so it can play on the 3D screen (see "The 3D stream screen" below). Leave empty to use the Twitch player instead | `https://1-2-3-4.sslip.io` |
| `TEST_DJ_NAME` | Testing only: a guest with this name becomes the DJ. Leave empty when live | |

## Step 1: Make a Twitch app (5 minutes, free)

1. Go to https://dev.twitch.tv/console and log in with your Twitch account. Twitch may ask you to turn on two-factor authentication first.
2. Click **Register Your Application**.
3. Name: anything, for example `My DJ Club`.
4. OAuth Redirect URLs: add the address of your club with a `/` at the end, for example `https://my-dj-club.onrender.com/`. You can add `http://localhost:3000/` too for testing on your own computer.
5. Category: **Website Integration**. Client type: **Public**.
6. Click **Create**, then **Manage**, and copy the **Client ID**. You do not need a client secret.

## Step 2: Put it online (about $7 a month)

The easiest host is Render (https://render.com), which runs it straight from GitHub.

1. Put this folder in a GitHub repository.
2. On Render, click **New > Web Service** and pick the repository.
3. Runtime: **Node**. Build command: `npm install`. Start command: `npm start`.
4. Plan: **Starter** ($7/month). The free plan falls asleep when nobody is using it, which would make a raid wait almost a minute at the door.
5. Under **Environment**, add `TWITCH_CLIENT_ID`. Your channel (`we_love_super`) is already built in.
6. Deploy. Render gives you an address like `https://my-dj-club.onrender.com`. Make sure it matches the redirect URL in your Twitch app exactly (with the `/` at the end).

Railway (https://railway.app, about $5/month) and Fly.io also work the same way.

## Step 3: Share it

Post the link in your Twitch chat, or make a chat command like `!club` with Nightbot or StreamElements that replies with the link.

## Try it on your own computer

You need Node.js 18 or newer (https://nodejs.org).

```
npm install
TEST_DJ_NAME=dj npm start
```

Open http://localhost:3000 and join as a guest. Join with the name `dj` to stand behind the booth.

To see what a raid looks like, run this in a second window. It adds 60 fake viewers who wander and dance:

```
node test/bots.js 60
```

To check that the stage and green room rules hold (start the server with `TEST_DJ_NAME=dj` first):

```
node test/rules.js
```

## Emotes

The **+** button in the emote bar opens your channel's 7TV, FrankerFaceZ and BetterTTV emotes (plus each service's global ones), with search and recently used. They float over your head like the regular emotes, animated ones included. The list refreshes every 30 minutes.

## The light show

The DJ gets a **Lights** button at the top. It opens the light desk:

- **Look:** Rainbow, Crossfire (white lasers firing across the room), Laser fan (lasers from above the booth sweeping over the crowd), Liquid sky (a rippling laser sheet above everyone's heads), Color wash (the room in one color).
- **Color:** tap a swatch or pick any color.
- **Beam lights:** about 50 sharp beam lights on the trusses and three hanging rings. Shapes: Down, Fan, Pyramid (every beam meets on the dance floor), Sunburst (up and out into the ceiling), Chase. They have their own color, so you can run red lasers with white beams. The rings and their hanging light tubes glow in the beam color.
- **Strobe**, **Build-up** and **Drop**. Drop floods the room with the color, fires every laser, switches the beams between pyramid and sunburst, and strobes for 16 beats. Build-up strobes faster and faster for 8 beats and then fires the drop by itself.
- **More looks:** Tunnel, Scanner, Ceiling grid, Blackout, plus **Auto pilot**, which changes looks and beam shapes on its own with the beat.
- **Second color** and color modes: one color, alternate on the beat, rainbow cycle, color chase down each row.
- **Beam shapes** also include Circle, Wave and Random, and a **Tilt** slider leans the beams toward the stage or the back.
- **Blinders** (a white blast into the crowd) and **Confetti**.
- **Brightness** and **Haze** sliders.
- **Scenes:** tap Save, then a number, to store the whole look. Tap the number later to bring it back. Scenes last until the server restarts.
- **Speed** and **Tempo:** type the BPM, or tap "Tap on the beat" along with the music (4 taps sets the tempo, and each tap lines the lights up with the beat). Dances follow the same beat.
- **Now playing:** text shown in a banner at the top for everyone.

The DJ can hand the lights to someone else: tap the person (or use the Crowd list) and choose "Hand over the lights". Everyone sees the same show. Drag down to look up at the lights. Anyone can tap "Flashing: full" to turn the strobe into a gentle pulse just for them. Phones skip the glow and the wet-floor reflections to keep things smooth; add `?nobloom` to the address to skip it on a computer too.

## The 3D stream screen (optional, free)

Twitch doesn't let websites draw its player in 3D, so for the stream to play *on* the big screen, the club needs its own copy:

1. OBS sends two copies at once with the free Aitum Multistream plugin: the normal one to Twitch, and a lighter one to a small media server.
2. The media server (MediaMTX, plus Caddy for free HTTPS) runs on an Oracle Cloud Always Free machine. `stream-server/oracle-setup.sh` sets it all up when pasted in as the machine's cloud-init script. Open TCP 80, 443, 1935 and 8189, and UDP 8189, in Oracle's security list.
3. Set `STREAM_URL` on Render to the address the setup prints. While the club copy is live, the club plays it on the 3D screen. When it isn't, the club goes back to the Twitch player.

The club plays it over WebRTC (about 1 second behind you) and falls back to HLS (a few seconds) when a viewer's network blocks WebRTC. WebRTC can't carry H.264 with B-frames, so set **B-frames to 0** for the club output in OBS (otherwise everyone gets HLS). The server converts OBS's AAC sound to Opus for WebRTC with ffmpeg.

Sound starts when someone clicks Join, or on their first tap after that. People who log in through Twitch get a "Tap for sound" button, because the login reloads the page. Club viewers only count as Twitch viewers if they also keep Twitch open, so the login screen asks them to.

## How it works

- `server.js` serves the web page and keeps track of everyone in the club. It checks each Twitch login with Twitch itself, so nobody can pretend to be you. It sends out positions 10 times a second, only for people who moved.
- `public/club.js` draws the club with Three.js and handles walking, dancing and emotes.
- With `STREAM_URL` set and the club copy live, the video plays as a texture on the 3D screen: WebRTC (WHEP) first, HLS through hls.js as the fallback.
- Otherwise the Twitch player is used: a real Twitch embed. Twitch pauses players that are tilted or covered, so it stays flat and is moved and resized every frame to sit over the big screen. If it starts paused or muted, click the video itself.
- The lights pulse at 124 BPM. They are not synced to your actual music yet.
