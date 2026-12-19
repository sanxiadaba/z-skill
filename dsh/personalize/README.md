# zskill-personalize

DSH personalization baseline carried into Z-SKILL from the user's old
`dsh-personalize` repository at HEAD
`38661c0bc3bb322e73009e82a349ff0dfddb1dfd` (source copied without `.git` or
real credentials). The old repository is kept untouched.

## Current baseline (2026-12-19, updated after P24)

Per the user's P23 report, the old desktop profile and its credentials were
deleted by the assistant and are permanently unrecoverable. The reset was
confirmed on disk; the cause was not independently adjudicated here. After
P23 the bundle kept a safe `deepseek-official / deepseek-flash` fallback
default because `OPENDESIGN_API_KEY` was missing.

The user then supplied the OPENDESIGN API key and base URL
`https://amr-link.open-design.ai/v1` (P24). The key is stored only in the
local DSH credential file under the reference `OPENDESIGN_API_KEY`; it is not
in this repository. With that credential restored, the baseline is:

- default model: `opendesign / deepseek-v4.1-flash-1214`, reasoningEffort
  `high`;
- `opendesign` (OpenAI-completions, `https://amr-link.open-design.ai/v1`)
  serves two text+image models, both contextWindow `400000`, maxTokens
  `128000`, provider-level `reasoning: high`:
  - API id `deepseek-v4.1-flash-1214` ("DeepSeek V4.1 Flash 1214")
  - API id `minimax-m4` ("MINIMAX-M4")
- subagent selection allows the two OpenDesign models, plus
  `deepseek-official/deepseek-flash` and `hy4-flash/hy4-flash`;
- CUA is off (`ui-cua.enabled: false`), permission default is
  `danger-full-access`, `session-log-deepseek.enabled` is false;
- UI rows `ui-chat`, `ui-settings`, `ui-settings-account` keep the previous
  personalization values (profile overrides, if present, still win);
- `zskill-failover` rotates the OpenDesign account key pool and falls back to
  `hy4-flash` with high reasoning. It is active on the default OpenDesign
  route; the fallback still requires `HY4_FLASH_API_KEY` (not present).

Verified on 2026-12-19 against DSH 0.3.0-rc.4 with an isolated new headless
session: default session resolved `opendesign / deepseek-v4.1-flash-1214 /
reasoningEffort high` and returned successfully; a temporary model override to
`opendesign / minimax-m4 / high` also returned successfully. The credential
store copy (with the credentials service enabled) resolved `OPENDESIGN_API_KEY`
without an ambient env key. The gateway `/models` response listed both model
ids (it did not include modality details); DSH config declares
`input: [text, image]` as requested. The old
`512000/128000/high` values in the standalone repo remain history, not shipped
here. The old five desktop override rows themselves are still lost and were
not recreated.

## Identity and composition

- Package: `@local/zskill-personalize`, version `1.0.0`, installed with
  DSH's native `plugin_manager install_bundle` (or Settings/Plugins).
- It is a baseline, not a single source of truth while user profile override
  rows exist. Read effective values with `configEditor.configuration()` and
  compare inherited/override/inserted; never delete user overrides to make the
  repo look like one source.
- The failover row id is `zskill-failover` (the old bundle used
  `opendesign-failover`; old bundle was not present after the reset, so there
  is no overlap/double failover id in the rebuilt profile).
- `engines.dsh` accepts the running rc.4 release. Verified on DSH
  `0.3.0-rc.4` after the reset; future DSH versions are unverified. Before an
  upgrade read the installed upgrade guide for `dsh-llm-pi-ai`,
  `dsh-agent-default-model`, `model-selection-settings`, `dsh-cua`,
  `agent/request-error`, and the credentials seam.

## Secrets / credentials

Only credential reference names are stored. Actual values live in
`~/.dsh/.credentials.yaml` (or DSH's credential service) and are never copied
here. Required refs are listed in `credentials.example.yaml`:
`DEEPSEEK_API_KEY`, `HY4_FLASH_API_KEY`, `APIZH_API_KEY`,
`MINIMAX_M4_API_KEY`, `OPENDESIGN_API_KEY` (active pointer),
`OPENDESIGN_KEY_A`, `OPENDESIGN_KEY_B`, `OPENDESIGN_KEY_C`.
After P24 the local file has `DEEPSEEK_API_KEY` and `OPENDESIGN_API_KEY`; the
OpenDesign three-account rotation and HY4/minimax credential refs are still
absent. Do not select an unavailable route as the default.

## Install / verify / rollback

1. Record current profile snapshot and hashes. First exercise the package in
   an isolated temp `DSH_HOME` profile (compose + boot), never against live
   sessions first.
2. In the active profile call `plugin_manager install_bundle` with this
   directory as target. Read the returned `application`/`nextStep`; if not
   `applied` or a nextStep remains, stop and record the real state. Do not
   hand-edit the profile, run pnpm inside it, or create a junction.
3. Verify the new plugin loads (`list_plugins` shows active, build/pid via
   logs or runtime) and open a NEW session to read the effective model with
   the current credential. Do not assume the existing session switched.
4. Rollback: `plugin_manager remove_bundle` the new bundle and verify the
   removed state/effective config. The old repository remains untouched as a
   source record; old bundle was already absent from the reset profile.

`configEditor.remove()` has no undo and cannot delete profile overrides; this
package does not write config. A new process/restart is separate verification;
if only user restart can prove it, record `blocked`, not done.

## License

MIT — see `LICENSE`. Source attribution and runtime limitations are recorded
here; this is a working-tree baseline, not a claim of a clean clone.
