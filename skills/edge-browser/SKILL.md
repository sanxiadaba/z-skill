---
name: edge-browser
description: >
  Control and debug Microsoft Edge through a local CDP bridge: navigate, click,
  type, fill forms, upload, screenshot/PDF, read DOM/accessibility, inspect
  console/network, emulate device/offline, run CDP. Use for web browsing,
  testing/debugging web apps, logged-in automation, scraping rendered pages,
  "接管/调试我的浏览器", or visibly opening a page.
---

# Edge browser control

`dshedge` drives one persistent, visible Edge instance over CDP. The bridge is a
zero-dependency Node daemon; the Edge profile keeps its cookies and logins, so
authenticated sites usually work without re-login.

`dshedge` is on PATH. If it is not, run
`node "$env:USERPROFILE\.dsh\browser\app\cli.mjs"` with the same arguments.
Paths honor `DSH_HOME` (`DSH_EDGE_DATA` overrides the browser data directory);
`~/.dsh/browser/app` is a junction to this skill's `app/` runtime and the rest is
runtime data. See `README.md` for the layout and `references/api.md` for the file map.

## First move

For user-facing browser tasks use the daily browser first:

```powershell
dshedge live ensure     # starts bridge + daily Edge if needed
dshedge live tabs
```

Do not launch Edge manually: `live ensure` attaches if the daily Edge already has CDP,
otherwise restarts the same daily profile with `--restore-last-session`. For the
separate automation profile use `dshedge status` then `dshedge start`; it does not
touch the daily browser.

This setup is the agent's job — never ask the user to run `dshedge` or start Edge.
Do not launch Edge yourself with either profile or start a second bridge: one Edge,
one bridge, many tabs.

## Live mode: the daily Edge profile

`dshedge live` controls the persistent daily profile on CDP port 9449; commands
without `live` use the separate automation profile. Both expose the same CDP
surface (tabs, DOM, input, console, network, screenshots, raw `cdp`).

- `live ensure` / any live page command may **restart the daily Edge** when it is
  running without CDP. It closes only Edge windows using the daily profile; other
  Edge profiles are left alone. The restart uses `--restore-last-session`; warn the
  user before running it if they have unsaved form input.
- `dshedge stop --all` closes only the automation Edge; the daily Edge is untouched.
- `edge://` pages are debuggable in live mode because the browser itself was started
  with CDP.
- Never change `--user-data-dir` on a profile with a signed-in account: Edge binds
  sign-in settings to that path, so changing it makes Edge treat them as tampered
  and clear them. Use a dedicated, path-stable profile instead.

## Core loop

Daily browser commands are shown with `live`; drop `live` to target the separate
automation profile.

1. **Open** — `dshedge live open <url>` (active tab) or `dshedge live new <url>`.
2. **Observe** — `dshedge live snapshot` for structure, `text` for prose, `shot` for pixels.
3. **Act** — `dshedge live click`, `type`, `press`, `upload`, `scroll`.
4. **Verify** — `dshedge live eval`, `text`, `wait`, `shot`.
5. **Debug** — `dshedge live console`, `net`, `cdp`.

For dynamic pages: `dshedge wait "<selector>"` or
`dshedge wait --fn "document.querySelector('#done') !== null"` before acting.
After any visual change, take a screenshot and look at it; do not assume the click
worked because the command returned `ok`.

## Commands

Prefix each command with `live` to target the daily browser (for example
`dshedge live eval ...`). Without `live`, the command targets the automation profile.

| Task | Command |
| --- | --- |
| Start / stop | `dshedge start [url]`, `dshedge stop [--edge]` |
| Tabs | `tabs`, `new <url>`, `activate <tab>`, `close [tab]` |
| Navigate | `open <url>`, `back`, `forward`, `reload [--hard]`, `history` |
| JavaScript | `eval "<expr>"`, `--file script.js` |
| Read page | `snapshot`, `text [sel]`, `html [sel]` |
| Screenshot | `shot [path] [--full] [--selector sel]`, `pdf [path]` |
| Input | `click "<sel|eN>"`, `type "<sel|eN>" "<text>"`, `press "<combo>"`, `upload`, `scroll` |
| Wait / assert | `wait "<sel|eN>"`, `wait --fn "<expr>"`, `expect "<sel|eN>" --text ...` |
| Debug | `console`, `net`, `body <requestId>`, `cdp <Method> '<json>'`, `trace ...` |
| State / frames | `cookies`, `storage`, `dialog`, `downloads`, `frames`, `--frame <id|url>` |

Target a tab with `--tab <id|url-substring|title-substring|index>` (prefer a URL
substring or full id; numeric indexes shift). `--session <id>` gives a client its
own remembered tab (soft isolation). Add `--json` for a machine-readable envelope;
use `eval --file script.js` (or `--file -`) for multi-line JS. Every flag:
`references/api.md`.

## Selectors

CSS (`#id`, `.class`), `text=Foo`, `xpath=//...`, shadow DOM (`host >>> button`),
and ARIA (`role=`, `label=`, `placeholder=`, `testid=`) all work; prefer `text=` or
role-like attributes over brittle nth-child chains. `click` reports `covered` for
overlays — close a real overlay first; use `--force` (JS `el.click()`) or
`--allow-covered` (coordinate click) only when the overlay is decorative. Actions
auto-wait for visibility, stability and hit-testing; raise `--timeout` for late
controls.

`snapshot` annotates actionable nodes with `[uid=eN]` refs; pass them to `click`,
`type`, `hover`, `wait` or `expect`. Refs are bound to one document generation:
after any navigation an old ref fails with `STALE_REF` — take a new snapshot.

`expect` retries until text/value holds and reports expected-vs-actual. Full
selector semantics, buffer limits (`DSH_EDGE_MAX_CONSOLE` / `DSH_EDGE_MAX_NETWORK`)
and shot-stitching details: `references/api.md#selector-semantics`.

## Debugging a web app

1. `dshedge live console --clear` and `dshedge live net --clear`; reproduce with
   `click` / `type` / `open`.
2. `dshedge live console` for errors, `net --failed-only` for failed requests,
   `body <requestId>` for a response payload.
3. For anything unwrapped, use raw CDP: `dshedge live cdp Network.setBlockedURLs
   '{"urls":["*.png"]}'`. Browser domains (`Target`, `Browser`, `Storage`) use
   `--tab browser`; `dshedge live devtools --open` opens the tab in DevTools.

Console/network buffers are in-memory per tab and cleared on bridge restart; clear
before reproducing. Full debug commands: `references/api.md#debugging`.

## Safety

- Profiles hold the user's login state, cookies and sessions — treat them as private.
- Confirm before irreversible actions: payments, posting, sending messages, deleting
  data, changing account settings.
- Live `beforeunload` dialogs are **not** auto-accepted (automation's are), so a
  navigation cannot silently discard unsaved input. On a `DATA LOSS` hint, ask the
  user before `dshedge live dialog --accept`.
- Do not read cookies, stored passwords or localStorage unless the task requires it.
- `cookies --clear` on the live profile is refused unless `--force`; it logs the
  user out of every site — only on explicit request.
- The bridge binds `127.0.0.1` with a per-run token in `~/.dsh/browser/state.json`;
  live CDP on 9449 has no token. Never expose either port: any local process that
  reaches 9449 controls the daily Edge.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `bridge did not start` | Read `~/.dsh/browser/logs/bridge.log`; check port 9333 |
| Edge is running but no CDP | `dshedge stop --all`, then `dshedge start` |
| `a JavaScript dialog is open` | `dshedge dialog --accept` or `--dismiss` |
| Click hits an overlay | Close it; `click --force` / `--allow-covered` only for decorative overlays |
| `STALE_REF` from a uid | Take a new `dshedge snapshot`; the document changed |
| Screenshot is blank | `dshedge activate <tab>` first; wait for `wait --fn "document.readyState==='complete'"` |
| 401 from bridge | `dshedge stop` then retry; state token rotated |
| `daily Edge: not connected` | `dshedge live ensure` (may restart Edge) |
| `live ensure` cannot open port 9449 | Close all Edge windows; then `dshedge live ensure` |

Full command, flag and HTTP API reference: `references/api.md`. Known limitations:
`references/api.md#limitations`.
