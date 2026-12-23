# DSH Edge Bridge

A zero-dependency Node.js bridge that lets DSH (or any local agent) drive Microsoft
Edge over the Chrome DevTools Protocol. It supports two isolated profiles:

- **daily** — the browser the user actually browses in, exposed on CDP port `9449`
- **automation** — a separate profile for scripted jobs, exposed on CDP port `9334`

The bridge owns the CDP connection, tab lifecycle, console/network buffers,
screenshots, input, cookies/storage and a raw CDP passthrough. The CLI is a thin
client over a local, token-authenticated HTTP API.

## Features

- Zero npm dependencies (Node 22+ built-in `fetch` and `WebSocket`)
- Persistent, visible Edge instance; survives CLI invocations and DSH restarts
- Two profile backends: daily browser and automation profile
- Real mouse/key input, DOM/JS evaluation, accessibility tree, text/HTML
- History navigation (back/forward/reload), tab history and window bounds
- Frame listing and frame-scoped `eval` / `text` / `html` / `wait`
- Screenshots (viewport, element, full page), PDF, uploads, downloads
- Console, exceptions, network requests and response bodies
- WebSocket frames, streaming (`dataReceived`) counters, response timing and initiators
- Retrying `expect` assertions, local trace timeline with an offline HTML viewer
- Full-page PNG stitching beyond the 16384px GPU cap (sections captured while scrolling)
- Cookies, localStorage/sessionStorage, dialogs, device/network emulation
- Raw CDP passthrough for anything not wrapped
- Local-only HTTP API with a per-run token
- Windows 10/11, Microsoft Edge

## Requirements

- Windows 10/11
- Microsoft Edge (stable)
- Node.js 22 or newer (`node --version`)

## Install

```powershell
git clone https://github.com/sanxiadaba/z-skill.git
cd z-skill\skills\edge-browser
.\scripts\install.ps1
```

This skill lives in the `z-skill` repository at `skills/edge-browser`, with
`SKILL.md` at the skill root. The installer resolves the skill root as the parent
of `scripts\` and turns both destinations into directory junctions:

- `%USERPROFILE%\.dsh\browser\app` -> `skills\edge-browser\app` (runtime)
- `%USERPROFILE%\.dsh\skills\edge-browser` -> `skills\edge-browser` (skill root)

These paths show the default `DSH_HOME=~/.dsh`; when `DSH_HOME` is set the
install, CLI and bridge use `$DSH_HOME\browser` and `$DSH_HOME\skills`. The
`DSH_EDGE_DATA` environment variable still overrides the browser data directory.

Nothing is copied, so the installed bridge always runs the code in this checkout and
the skill always matches the repository — no reinstall after a pull. It also creates
`dshedge.cmd` / `dshedge.ps1` in `%APPDATA%\npm`. Existing junctions are replaced;
a real directory at either destination is refused (move/remove it yourself first).

For a manual install, junction `app\` and this skill directory to those locations
instead of copying, then put this on PATH:

```powershell
node "$env:USERPROFILE\.dsh\browser\app\cli.mjs" status
```

## Quick start

The agent workflow — `live` first, core loop, selectors and safety — lives in
[SKILL.md](SKILL.md); command and HTTP details live in
[references/api.md](references/api.md).

## Architecture

```
CLI / agent
    │  JSON over HTTP, 127.0.0.1:9333 (token auth)
    ▼
bridge daemon
    │  Chrome DevTools Protocol over WebSocket
    ├── automation Edge   127.0.0.1:9334   ~/.dsh/browser/edge-profile
    └── daily Edge        127.0.0.1:9449   ~/.dsh/browser/edge-daily
```

Why the two profiles: Chromium/Edge 136+ refuse `--remote-debugging-port` when
`--user-data-dir` is the default Edge profile. A dedicated, path-stable profile avoids
that restriction and keeps automation away from the user's normal browser state.
Never change `--user-data-dir` on an existing profile: Edge binds sign-in settings
to that path and will invalidate them when it changes. Use the
stable profile path only; do not rewrite it after first use.

## Command overview

| Task | Command |
| --- | --- |
| Daily browser | prefix any page command with `live` |
| Start / status | `dshedge live ensure`, `dshedge status` |
| Tabs | `tabs`, `new <url>`, `activate <tab>`, `close [tab]` |
| Navigate | `open <url>`, `back`, `forward`, `reload [--hard]`, `history` |
| Window | `window [--maximize|--minimize|--normal] [--width px --height px]` |
| Frames | `frames`; `eval/text/html/wait --frame <id|url>` |
| JavaScript | `eval "<expr>"`, `--file script.js` |
| Read | `snapshot [eN]`, `text [sel]`, `html [sel]` |
| Screenshot / PDF | `shot [path] [--full]`, `pdf [path]` |
| Input | `click`, `type`, `press`, `hover`, `scroll`, `upload` (accept a selector or a snapshot `eN` ref) |
| Debug | `console`, `net`, `body <requestId>`, `cdp <Method> '<json>'` |
| Assert / trace | `expect "<sel>" --text ...`, `trace start` / `trace stop` / `trace show` |
| State | `cookies`, `storage`, `dialog`, `downloads`, `emulate` |

Run `dshedge help` for the full command list and `references/api.md` for the
HTTP API.

### Selectors

- CSS: `#id`, `.class`, `[data-testid=...]`
- Text: `text=Sign in`
- XPath: `xpath=//button[contains(., "Save")]`
- Shadow DOM: `my-app >>> button.primary`

Prefer URL substrings or full tab ids for `--tab`; numeric indexes shift when tabs
open or close.

## Security and limits

Security model and agent safety rules: [SKILL.md](SKILL.md#safety). Known
limitations: [references/api.md](references/api.md#limitations).

## Tests

The integration suite launches its own Edge profile on ephemeral ports and serves
local fixture pages, so it never touches the daily browser or its tabs.

```powershell
npm test
# or, for CI / a desktop-free session (window and live tests are skipped):
$env:DSH_TEST_HEADLESS='1'; npm test
```

It covers lifecycle, tab churn, navigation/history, slow-document waits,
beforeunload, DOM/input/shadow DOM, forms, Unicode, screenshots/PDF, JPEG and
emulation-state restoration, tall-page caps, console/network bodies, cookies/storage,
dialogs, uploads, downloads, frames, window bounds, raw browser CDP, bridge restart,
Edge crash recovery, live-profile isolation and bridge/tab soak loops.

## Development

```powershell
node --check app\bridge.mjs
node --check app\page.mjs
node --check app\cdp.mjs
node --check app\cli.mjs
```

The bridge is intentionally dependency-free. `app/cdp.mjs` is a small CDP client over
Node's global `WebSocket`; `app/page.mjs` contains page-level actions; `app/bridge.mjs`
owns Edge lifecycle and the HTTP server; `app/cli.mjs` is the user-facing client.

## License

MIT. See [LICENSE](LICENSE).
