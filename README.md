# SpotiAmp

A retro, late-90s desktop-player-style front end for **Spotify** that runs entirely in the browser. It's a static site with no build step and no server, so you can host it on GitHub Pages.

![SpotiAmp screenshot](docs/screenshot.png)

## Features

- **Main window**: 7-segment time display (click it to switch between elapsed and remaining), a scrolling bitmap-font title marquee, spectrum analyser / oscilloscope, volume, balance, seek bar, transport buttons, shuffle, and repeat (off / all / one).
- **Equalizer**: 10 bands plus preamp, an EQ curve preview, 18 presets, and AUTO, which picks a preset from the artist's genre.
- **Playlist editor**: virtualised list, multi-select (Shift/Ctrl), double-click or Enter to play, Delete to remove, sort/randomize/reverse, a jump-to-track box (J), running-time display, and a resize grip.
- **Library**: your playlists, Liked Songs, Spotify search, and opening any Spotify track, album or playlist link.
- **Windows**: drag by the title bar with edge snapping. Docked windows move with the main window (Shift-drag to undock). Double-click a title bar for windowshade mode. Size can be auto-fit, 1x, 2x or 3x, and the layout is remembered.
- **Playback**:
  - **In this browser** via the Spotify Web Playback SDK (needs Spotify Premium).
  - **Remote control** of your other Spotify devices (phone, desktop app, speakers), with a device picker.
- **Demo mode** works with no account. It plays procedurally generated chiptune tracks through Web Audio, so the EQ, balance and visualizer process real audio.
- Media keys and OS media controls (Media Session API), keyboard shortcuts, and layouts for desktop and mobile.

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
- **The EQ and balance are visual-only for Spotify audio.** Spotify streams are DRM-protected and can't be routed through Web Audio, so in Spotify mode the EQ shapes the visualizer and the visualizer is simulated (it pulses with playback and follows the EQ and volume). In demo mode both work on real audio.
- **December 2026**: Development Mode was renamed to the **Personal** tier (same limits, no migration needed), and `GET /artists`, retired in February, works again. SpotiAmp uses it for the EQ's AUTO preset and fails quietly if it's unavailable.
- **Development Mode API changes (February 2026)**:
  - SpotiAmp reads playlists from `/playlists/{id}/items` first and falls back to the older `/tracks` endpoint.
  - It reads both the `item` and the legacy `track` fields.
  - Search is limited to 10 results per type.
  - Spotify may only return tracks for playlists you own or collaborate on.
- Local files in playlists can't be streamed through the API and are skipped.

## Deploy to GitHub Pages

The workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) publishes the site on every push to `main`.

1. **Settings → Pages → Build and deployment → Source: GitHub Actions**. On a private repository, Pages needs a paid GitHub plan.
2. Push to `main` (or run the workflow by hand). The site goes live at `https://<your-user>.github.io/SpotiAmp/`.
3. Add that URL as a Redirect URI in the Spotify dashboard (see step 2 above).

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
  - EQ presets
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
| Alt+G / Alt+E | Toggle equalizer / playlist editor |
| Ctrl+D | Double size |

## Project layout

```
index.html            markup for the three windows
config.js             optional hard-coded Spotify Client ID
css/skin.css          the skin (an original "graphite + green" theme)
js/main.js            app wiring: modes, UI state, menus, dialogs, shortcuts
js/auth.js            PKCE login, token refresh
js/api.js             Web API client (+ 2026 endpoint fallbacks)
js/players/           BasePlayer, SpotifyPlayer (SDK + remote), DemoPlayer + synth
js/eq.js              equalizer window & presets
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
