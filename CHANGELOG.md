# Changelog

All notable changes to this project are documented here.

## 0.4.3 — 2027-01-02

Automated DSH compatibility sync for DSH `0.4.0-rc.2`.

### Changed

- The existing `engines.dsh` range (^0.3.0-rc.2 || ^0.4.0-rc.1) already admitted this release.
- Recorded DSH `0.4.0-rc.2` in `.github/dsh-compat.json` and bumped the plugin patch version for this compatibility release.

## 0.4.2 — 2026-12-27

DSH 0.4 Workspace compatibility on a dual 0.3 / 0.4 support range.

### Fixed

- **Workspace reads no longer use the removed `workspace.path` field.** DSH
  0.4 moved a Workspace's directories into an owned environment: the plugin now
  reads the main directory through
  `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`.
  This applies to session-adoption scans, active-Workspace summaries, Workspace
  creation/attachment results, cross-harness candidate hints, and import results.
- **Every directory of a DSH 0.4 default environment is matched.** The plugin
  now reads `environments.get(defaultEnvironmentId).resources` and indexes all
  `kind: 'dir'` entries, not just the main directory. Session adoption,
  activity attribution, import hints/resolution and Workspace reuse now match
  a session whose canonical `cwd` is an additional Workspace directory, so no
  duplicate Workspace is created. The first Workspace in registry list order
  wins when resources overlap. Externally reported `path` / `workspacePath`
  fields still mean the main directory.
- **Workspaces sharing directories are handled by identity.** Activity is
  keyed by Workspace id instead of directory path. A sibling Workspace no
  longer inherits another's activity or attachment.
- **The seed artifact is checked against the real runtime.** An optional
  contract test loads the installed `@deepseek-ai/dsh-session` and
  `@deepseek-ai/dsh-session-store` validators and replays a multi-turn artifact
  with reasoning, tool calls, tool results and usage. It runs in CI when
  `DSH_INSTALL_DIR` is supplied and skips in a dependency-free local `npm test`.
  The contract passed against both installed `0.3.0-rc.5` and `0.4.0-rc.1`.

### Changed

- Package version is now `0.4.2`, and `engines.dsh` is
  `^0.3.0-rc.2 || ^0.4.0-rc.1`. The new environment reader is used on DSH 0.4;
  the retained `workspace.path` fallback was verified on a real npm-installed
  DSH 0.3.0-rc.5 in an isolated `DSH_HOME`: linked installation without a
  version exemption after this range change, Web Host startup, authenticated
  `GET /session-adopt/status` (200 JSON), a pi import creating a Workspace,
  and a follow-up manual scan reporting one active Workspace with zero errors.
  The 0.4 line was verified on 0.4.0-rc.1. Each DSH 0.x minor remains a new
  compatibility boundary and must be revalidated.
- The Workspace mocks in the import tests now model DSH 0.4 environments
  (no `Workspace.path`, membership independent of `cwd`, one owning Workspace),
  and new route-level tests cover 0.4-shaped scan and creation flows.
- **Automated upstream compatibility tracking.** `check.yml` now tests both
  supported runtime lines in real isolated DSH Web boots and runs the imported
  session contract against each installed runtime. The new
  `dsh-upstream-watch.yml` reads npm's stable `latest` dist-tag every six
  hours, stages a conservative patch version/range/changelog update for newer
  releases, validates it against the real target runtime, and opens a pull
  request only after every check passes. Preview channels and exact versions
  can be validated manually; failures are filed as issues with the proposed
  patch attached. See the README's DSH compatibility automation section.

## 0.4.1 — 2026-12-15

DSH 0.3.0-rc.2 compatibility for the plugin's HTTP routes and session writes.

### Fixed

- **Import dialog and sync routes no longer fail with HTTP 400.** DSH 0.3 removed
  `ctx.connection.requestRejection()`, which the plugin called at the top of all seven HTTP
  routes, so every handler threw before it reached its own logic. Each route now declares
  `auth: 'required'` and relies on the current WebServer admission flow for Host/Origin and
  browser-session checks.
- **Imported sessions are written through the current SessionData service.** The legacy
  `ctx.sessions.prepare(id, { seed, meta })` call was removed from DSH; imports now use
  `ctx.sessionData.create(header, { seed })`, which validates the header and seed and stores the
  session. The Host half now injects `sessionData` instead of `connection` and `sessions`.

### Changed

- Requires DSH 0.3.0-rc.2 or newer (`engines.dsh`); the route-auth and SessionData APIs used here
  are the current ones.
- README/README.zh and the import-service tests describe the current route auth and session-write
  paths.

## 0.4.0 — 2026-12-09

Search inside the import dialog.

### Added

- **Search box in the import dialog.** Filter detected sessions by title, working directory, model,
  harness or store label; several space-separated words must all match, case-insensitively.
- **Path search.** A path-shaped query (`D:\code\my-app`, `~/code/app`, `/srv/app`) is matched as one
  phrase against the candidates' working directories — spaces in folder names included — so typing a
  folder lists the conversations held under it. Results rank exact folder, then nested folder, then a
  loose substring; the row header shows `matched / total` and a **Path** chip marks path mode.
- **Host route `POST /session-import/search`.** The host filters the scan cache in memory, so matches
  are complete even when the scan page the client received was truncated, and no adapter or foreign
  store is touched. Body `{ "query": "…", "limit": 200 }`, response `{ ok, search: { query, terms,
  candidateCount, matchedCount, candidates, truncated } }`.
- **Resilient client search.** Local filtering answers instantly and takes over when an older host has
  no search route; a debounced, abortable request reconciles with the complete host answer.
- **Keyboard and a11y affordances.** `Ctrl`/`Cmd`+`F` focuses the search box, `Esc` clears a non-empty
  query before the modal closes, the match count is a live region, and both empty states are distinct
  ("no external sessions" vs "no sessions match this search").
- **Select all follows the filter.** With a query active, **Select all** selects the rows currently
  listed, not sessions the filter hid.
- **Tests**: `test/import-search.test.mjs` covers match semantics, path matching and ranking, phrase
  handling for folders with spaces, page limits, request validation, and the status surface.

### Changed

- `GET /session-import/status` now also reports `candidateCount` (the searchable universe of the last
  scan).
- README/README.zh document the search box, the new route, and the boundary that search covers scanned
  metadata only — a session created after the last scan needs a rescan first.

## 0.3.1 — 2026-11-12

Scan clean-up and documentation accuracy.

### Fixed

- **Empty chat shells are no longer listed.** A Copilot session file created by opening the chat without
  sending a request contains no conversation; it appeared in the import dialog but could only fail with
  `empty-session`. Such files are now omitted from a scan.
- The Copilot scan-cost and adapter-test notes describe the behavior without quoting numbers from one
  particular development environment.

## 0.3.0 — 2026-11-11

VS Code Copilot import, and cross-platform path handling.

### Added

- **`copilot` adapter**: detects and imports GitHub Copilot Chat sessions stored by VS Code.
  Reads `User/workspaceStorage/<id>/chatSessions/` for every VS Code variant (stable, Insiders,
  VSCodium, Code - OSS) plus the folder-less `globalStorage/emptyWindowChatSessions`; the session's
  working directory comes from that workspace's `workspace.json`, so imports land in the Workspace the
  user had open. `COPILOT_USER_DATA_DIR` / `VSCODE_USER_DATA_DIR` override the search.
- **Operation-log replay** for the append-only `.jsonl` chat format introduced by
  microsoft/vscode#286644 (VS Code ~1.109 / Insiders): `kind 0` snapshot, `kind 1` set, `kind 2`
  push/splice, `kind 3` delete, identical to `objectMutationLog.ts`. Legacy single-file `.json`
  sessions are read too.
- Transcript mapping for the Copilot response parts: streamed markdown fragments merge into one text
  block, `thinking` becomes reasoning, `toolInvocationSerialized` becomes a paired
  `tool-call`/`tool` message (structured `resultDetails` output, captured terminal output with escape
  sequences stripped, or the past-tense summary), answered `questionCarousel` prompts are kept as
  text; progress markers, `codeblockUri`, `undoStop`, MCP-server and edit-group parts are dropped.
- Tests: 15 synthetic-fixture tests (replay semantics, workspace mapping, transcript mapping, forged
  and escaping keys, truncated logs, legacy files) plus a real-store integration test that lists and
  reads local Copilot sessions when a store is present.

### Fixed

- **Windows support for cross-harness import.** The host rejected every Windows working directory
  because candidate paths were validated with `startsWith('/')`; absolute-path checks now use
  `path.isAbsolute` in `import/events.js`, `import/index.js` and `import/registry.js`, and a new
  Workspace title is derived with `path.basename` instead of splitting on `/`. Before this change a
  scan reported every session as `cwd-unresolved` on Windows and every import failed with
  `missing-cwd`.
- The adapter tests no longer assume POSIX paths.

## 0.2.0 — 2026-11-10

Cross-harness session import.

### Added

- **Detect sessions from other local agent harnesses** and import them as native DSH sessions.
  The first-class adapter is `pi` (session format v1–v3, active-branch selection, usage tokens, tool
  calls/results); optional adapter slots exist for Claude Code, Codex, Gemini CLI and OpenCode.
  Foreign stores are opened read-only and discovery reads metadata only.
- **Import sessions sidebar action** opening a picker window: harness badge, title, cwd, message count,
  model, target Workspace hint, multi-select, select-all/clear/rescan, per-row outcomes, English and
  Chinese copy, accessible modal behaviour.
- **Validated native session synthesis** (`import/events.js`): one turn per user message, one step per
  assistant response, paired `tool/call`/`tool/result`, an interrupted-result repair
  (`TOOL_OUTCOME_UNKNOWN`) for advertised calls whose result never arrived, a protected empty
  `system/message` surface head so the session can be resumed, and a derived `session/title`.
- **Validate-before-write**: the candidate log is checked through the installed `Session` restore path;
  the durable log is written in one append batch through `ctx.sessionPersistence`.
- **Deterministic session ids** (`import/ids.js`, UUIDv5 over harness + foreign id) make re-import
  idempotent — repeats report `already-imported` instead of duplicating.
- **Workspace creation/attachment**: imports land in the Workspace matching the canonical `cwd`; a
  missing Workspace is created on an explicit import and the change reaches the client through the
  Workspace follow stream.
- **Scriptable routes**: authenticated `GET /session-import/sources`, `POST /session-import/scan`,
  `POST /session-import/import`, `GET /session-import/status`. Request bodies are size-capped JSON and
  carry only adapter ids and opaque candidate keys — never filesystem paths.
- **Configuration**: `importEnabled`, `maxMessages`, `maxCandidates`.
- **Tests**: self-contained event-builder and import-orchestrator suites (`npm test`), plus the `pi`
  adapter integration test over the real local store.

### Changed

- README/README.zh documented the import flow, routes, adapters, configuration and the limitations of
  imported snapshots (no incremental refresh, no session delete/repair API, images normalized to text).
- Security notes clarified: import writes a **new native session log** through `ctx.sessionPersistence`,
  while foreign stores remain read-only.

### Verified

- Real pi sessions convert to logs that pass the Harness v4 restore path; an imported session was
  resumed in a live DSH profile (appended turn, model call, reply) and the resulting log still
  validates.

## 0.1.0 — 2026-11-06

Initial release.

- Host scan of durable sessions created by other processes, attached to the Workspace matching
  each session's canonical `cwd`.
- Startup full scan, active-workspace scan every 2 hours, and focus-driven active scan.
- Automatic Workspace creation for new sessions, gated so a deliberately deleted Workspace is not
  recreated on every restart.
- Sidebar **Sync sessions** action with last-result tooltip and `+N` badge.
- Client session-catalog refresh after a scan, including automatic refresh when Workspace
  membership references an unknown session.
- Auth-fenced `POST /session-adopt/scan` and `GET /session-adopt/status` routes.
- English and Chinese UI and documentation.
