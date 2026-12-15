# SpotiAmp

A retro, late-90s desktop-player-style front end for **Spotify** that runs entirely in the browser. It's a static site with no build step and no server, so you can host it on GitHub Pages.

![SpotiAmp screenshot](docs/screenshot.png)

## Features

- **Main window**: 7-segment time display (click it to switch between elapsed and remaining), a scrolling bitmap-font title marquee, spectrum analyser / oscilloscope, volume, balance, seek bar, transport buttons, shuffle, and repeat (off / all / one).
- **Equalizer that really processes the sound**: 10 bands plus preamp, a curve preview, 18 built-in presets, AUTO (picks a preset from the artist's genre), your own saved presets, and import/export of classic **.EQF** preset files. The EQ also has a windowshade mode. For Spotify audio, see **Live EQ** below.
- **Live EQ for Spotify** (desktop Chrome/Edge): routes your Spotify playback through the real equalizer, balance and visualizer.
- **Visualization options**: spectrum or oscilloscope; normal, fire or line style; thick or thin bands; peaks; falloff speeds; dots, lines or solid scope. Right-click the visualizer.
- **Playlist editor**: virtualised list, multi-select (Shift/Ctrl), double-click or Enter to play, Delete to remove, **drag to reorder** (or Alt+↑/↓), **queue a track to play next (Q)**, sort/randomize/reverse, jump to track (J), running-time display and a resize grip.
- **Playlists**: save and reload named lists (Ctrl+S, then List → Saved lists), import and export **M3U/M3U8**, and **Save to Spotify** as a new Spotify playlist.
- **Skins**: Graphite, Steel, Amber, Ocean and Synth (Ctrl+P → Preferences), including the LCD colours.
- **Preferences** (Ctrl+P): skin, size, title scrolling, time remaining, track numbers, all visualizer settings, fade-out length.
- **Library**: your playlists, Liked Songs, Spotify search, and opening any Spotify track, album or playlist link.
- **Windows**: drag by the title bar with edge snapping. Docked windows move with the main window (Shift-drag to undock). Double-click a title bar for windowshade mode. Size can be auto-fit, 1x, 2x or 3x, and the layout is remembered.
- **Playback**:
  - **In this browser** via the Spotify Web Playback SDK (needs Spotify Premium).
  - **Remote control** of your other Spotify devices (phone, desktop app, speakers), with a device picker.
- **Demo mode** works with no account. It plays procedurally generated chiptune tracks through Web Audio, so the EQ, balance and visualizer process real audio.
- **Phones**: in portrait the player fills the screen exactly, edge to edge, with the playlist taking the remaining height. See [On a phone](#on-a-phone).
- Media keys and OS media controls (Media Session API, including the lock screen on phones) and keyboard shortcuts.

## Set up Spotify (about 2 minutes)

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and **create an app**.
2. Add a **Redirect URI**. It must match exactly, including the trailing slash:
   - GitHub Pages: `https://<your-user>.github.io/SpotiAmp/`
   - Local: `http://127.0.0.1:8080/` (Spotify only allows `http` for loopback IPs, not `localhost`)
   
   SpotiAmp shows the exact URI for wherever it is running under **O menu → Spotify setup…**.
3. Under *Which API/SDKs are you planning to use?*, tick **Web API** and **Web Playback SDK**.
4. Copy the app's **Client ID** and either:
   - paste it into **O menu → Spotify setup…** (it's saved in that browser's localStorage), or
   - put it in [`config.js`](config.js) so every visitor uses it.

   The Client ID is not a secret. SpotiAmp uses the Authorization Code flow with **PKCE**, so no client secret exists anywhere.
5. Under **User Management**, add every Spotify account that will log in. New apps are on the **Personal** tier (called Development Mode before December 2026): up to 5 users besides the owner, and the owner needs Premium.

### Spotify platform limits you should know

- **Premium is required** to play audio in the browser (Web Playback SDK). Without it, SpotiAmp falls back to controlling the Spotify device that's already active.
- **Spotify audio needs Live EQ to be equalised.** Spotify streams are DRM-protected, so a page can't feed its own Spotify playback into Web Audio. Without Live EQ, the EQ and visualizer are visual-only in Spotify mode (the EQ graph shows **VISUAL ONLY**). In demo mode, everything always works on real audio.
- **December 2026**: Development Mode was renamed to the **Personal** tier (same limits, no migration needed), and `GET /artists`, retired in February, works again. SpotiAmp uses it for the EQ's AUTO preset and fails quietly if it's unavailable.
- **Development Mode API changes (February 2026)**:
  - SpotiAmp reads playlists from `/playlists/{id}/items` first and falls back to the older `/tracks` endpoint.
  - It reads both the `item` and the legacy `track` fields.
  - Search is limited to 10 results per type.
  - Spotify may only return tracks for playlists you own or collaborate on.
- Local files in playlists can't be streamed through the API and are skipped.

## On a phone

Open the site in portrait and SpotiAmp switches to a phone layout:

- The three windows are locked in one column exactly as wide as the screen. The playlist stretches to the bottom, clear of the notch and the home indicator.
- Hiding or shading the EQ (double-tap its title bar) gives the playlist the extra space.
- Rotating to landscape switches to the normal floating windows. Rotating back returns to the phone layout.

Touch controls:

| Gesture | Action |
| --- | --- |
| Tap a track | Select it |
| Double-tap a track | Play it |
| Swipe the playlist | Scroll (with momentum) |
| Long-press a track | Track menu: play, play next, move up/down, remove… |
| Long-press the player or EQ | Main menu (same as right-click) |
| Double-tap a title bar | Windowshade |
| Drag a slider | Volume, balance, seek, EQ bands |

Taps that land just beside one of the small skin buttons still press it.

**Add to Home Screen** (Safari: Share → Add to Home Screen; Chrome: ⋮ → Add to Home screen / Install app) to run SpotiAmp full screen with its own icon and no browser bars.

Spotify playback on a phone: Spotify doesn't officially support its Web Playback SDK in mobile browsers. Where it doesn't start, SpotiAmp says so and works as a **remote control** for the Spotify app or another device (O menu → Devices…). Start something playing in the Spotify app, then control it from SpotiAmp. Live EQ isn't available on phones. Demo mode plays (with the real EQ) on phones too.

## Live EQ (real equalizer for Spotify)

Desktop Chrome or Edge 109+ can capture another tab's audio and mute the original. SpotiAmp uses that:

1. Click the EQ graph (or **O menu → Live EQ**) and press **1. Open audio engine**. A small pop-up opens. Press **Start audio engine** in it. Spotify playback moves to that pop-up.
2. Back in SpotiAmp, press **2. Share engine audio**. In the browser's share dialog, choose the **Chrome Tab** called *SpotiAmp audio engine* and keep **Also share tab audio** on.

The EQ graph then shows **LIVE**. The equalizer, preamp, balance and the real spectrum analyser now act on your Spotify music. The pop-up's own output is muted, so you only hear the processed sound.

- Keep the pop-up open (it can be minimised). Closing it, pressing the browser's **Stop sharing**, or **Turn off Live EQ** moves playback back to the normal in-page player.
- Allow pop-ups for the site if the browser blocks the engine window.
- It adds a little latency and needs Premium, like all in-browser Spotify playback.
- Not available in Firefox, Safari or mobile browsers. The EQ stays visual-only there.
- The capture pipeline is covered by an automated test in a real (headed) Chromium. Playback of genuine Spotify DRM audio through it has not been tested by me, because that needs a real Premium account.

## Deploy to GitHub Pages

The site is plain static files, so GitHub Pages can serve the repository root directly.

1. **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`, folder `/ (root)`. On a private repository, Pages needs a paid GitHub plan.
2. Every push to `main` goes live at `https://<your-user>.github.io/SpotiAmp/` within a minute or two.
3. Add that URL as a Redirect URI in the Spotify dashboard (see step 2 above).

If you'd rather publish only the app files, set Source to **GitHub Actions** and run [`.github/workflows/pages.yml`](.github/workflows/pages.yml) (manual trigger; add `push` to its `on:` to run it on every push).

Any static host works too: serve the repository root.

## Run locally

```bash
npm start                # serves on http://127.0.0.1:8080/
```

No install is needed to run the app. `npm install` is only needed to run the tests.

## Tests

```bash
npm install
npx playwright install chromium
npm test
```

- `tests/unit.test.mjs`:
  - PKCE, checked against the RFC 7636 test vector
  - auth URL building
  - Spotify URL parsing
  - the playlist item format (`item` vs `track`)
  - the bitmap font
  - EQ presets, `.EQF` read/write round trip, M3U read/write
- `tests/e2e-demo.test.mjs`: the whole UI in a real browser in demo mode:
  - playback, visualizer output and EQ
  - windows: docking, shade, sizing
  - playlist editing, library, persistence
  - mobile layout
- `tests/e2e-spotify.test.mjs`: Spotify mode against a mocked Web API and a fake Web Playback SDK:
  - the exact request bodies for play, shuffle and repeat, and the device IDs used
  - the `/items` → `/tracks` fallback
  - token refresh
  - non-Premium fallback to remote control, and the device picker
  - the full PKCE redirect login, including rejection of a forged `state`
  - queue (`POST /me/player/queue`), Save to Spotify, and the reconnect prompt when an old login lacks the new permission
- `tests/e2e-features.test.mjs`: user EQ presets and `.EQF` import/export, EQ shade, visualizer options, drag reorder, queue, saved lists, M3U, skins and preferences, fade-out stop, wheel volume, marquee drag
- `tests/e2e-mobile.test.mjs`: phone emulation (iPhone SE, 15 Pro, 15 Pro Max, Pixel 7, Galaxy S9+) with real touch events. It checks that the layout fills the screen exactly, re-packing, rotation, safe-area insets, tap/double-tap/swipe with momentum, long-press menus, finger sliders, dialog scrolling and the web-app manifest
- `tests/e2e-live.test.mjs`: Live EQ end to end in a **headed** Chromium: the engine pop-up plays a tone, the main window captures it through tab capture, and the test checks that cutting the EQ really lowers the captured level. It needs a display, so it is skipped unless `DISPLAY` is set. Run everything with `xvfb-run -a npm test` (CI does this), or just this test with `npm run test:live`.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Z / X / C / V / B | Previous / Play / Pause / Stop / Next |
| Space | Play / pause |
| ← / → | Seek -5 s / +5 s |
| ↑ / ↓ | Volume |
| S / R | Shuffle / repeat (off, all, one) |
| L | Open (playlists, liked songs, search, URL) |
| J | Jump to track |
| I | Track info |
| Shift+V | Fade out and stop |
| Ctrl+Z / Ctrl+B | First / last track |
| Numpad 4 / 5 / 6 / 8 / 2 | Previous / Play / Next / Stop / Pause |
| Mouse wheel on main window | Volume |
| Q | Queue selected tracks to play next |
| Alt+↑ / Alt+↓ | Move selected tracks up / down |
| Ctrl+S / Ctrl+O | Save playlist / open a Spotify link |
| Ctrl+T | Time elapsed / remaining |
| Ctrl+P | Preferences |
| Alt+G / Alt+E | Toggle equalizer / playlist editor |
| Ctrl+D | Double size |

Drag the scrolling title to scroll it by hand; click it for track info. Right-click the visualizer for its options.

## Project layout

```
index.html            markup for the three windows
config.js             optional hard-coded Spotify Client ID
css/skin.css          the skins (original themes; Graphite is the default)
js/main.js            app wiring: modes, UI state, menus, dialogs, shortcuts
js/auth.js            PKCE login, token refresh
js/api.js             Web API client (+ 2026 endpoint fallbacks)
js/players/           BasePlayer, SpotifyPlayer (SDK + remote), DemoPlayer + synth
js/eq.js              equalizer window, presets, .EQF files
js/audio/             EQ filter chain (shared) and Live EQ capture
engine.html, js/engine.js  the Live EQ audio-engine pop-up
js/m3u.js             M3U import/export
js/ui/touch.js        long-press menus and tap assist for touch screens
manifest.webmanifest  installable web app (Add to Home Screen)
js/visualizer.js      spectrum / oscilloscope
js/playlist.js        playlist editor list
js/library.js         open dialog (playlists, liked, search, URL)
js/ui/                sliders, windows (drag/dock/shade/zoom), menus, dialogs
js/font.js, lcd.js    bitmap font, 7-segment digits, marquee
mockup/               the static design mockup
tests/                unit + Playwright end-to-end tests, static dev server
```

---

SpotiAmp is a fan project inspired by classic desktop media players. It is not affiliated with or endorsed by Spotify or Winamp. Spotify is a trademark of Spotify AB.
