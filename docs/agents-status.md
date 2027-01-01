# Cursor and Antigravity integration status

**Incomplete. Agents: 0/4 proven (0%) | Stage 1 | Now: real local hook payloads.**

A surface is proven only after real local capture, restart, rewind and safety checks. Synthetic tests do not count. Existing Codex and Claude support remains enabled. New sources are deliberately rejected by the live receiver.

## Baseline and environment

- Public checkout started at the V1 release commit. No push, tag or release has been made.
- Baseline npm run check passed on Windows, with 191 unit tests and 31 desktop tests.
- After the groundwork changes, npm run check passed with 199 unit/integration tests and 31 desktop tests. Typecheck and build also passed. This is one full run, and the new adapters remain unverified.
- Antigravity App executable reports 2.0.6.0. The staged IDE package reports 1.0.107.0; an installed, runnable IDE version has not been verified.
- Antigravity CLI and Cursor executables were not found on PATH or in the usual installation locations. Their versions are unverified. Cursor configuration directories alone do not prove an installed executable.
- Computer Use failed to initialize twice with an OS path error. Interactive agent payloads could not be collected here.
- A subsequent retry, including a kernel reset, returned the same OS error. The installed App reported 2.0.6.0, but no App process or real probe events were present at the follow-up check. No live capture was proven.
- Playwright connected to the installed App and created the disposable project. The app reported No Model Selected. Both visible model options were disabled, so a real agent turn could not run. The sample stayed unchanged and no hook log was created. The owned test instance was closed cleanly. Model access must be available through the normal app UI before retrying.
- The supplied Cursor hooks URL returned documentation branded for another product. Its contents cannot establish Cursor behavior. The [Antigravity hook documentation](https://antigravity.google/docs/hooks/) describes separate data directories, conversation IDs, invocation boundaries, and a fullyIdle stop flag. Installed behavior still needs verification.
- [Cursor hooks URL](https://cursor.com/docs/hooks) and [Antigravity hooks](https://antigravity.google/docs/hooks) were checked. No example below is represented as a real captured fixture.

## Surface evidence

| Surface | Status | Evidence |
| --- | --- | --- |
| Cursor 2.x or newer | Unsupported | Executable and real payloads unverified |
| Antigravity App | Unsupported | Installed version found; real hooks unverified |
| Antigravity IDE | Unsupported | Staged package found; runnable surface and hooks unverified |
| Antigravity CLI | Unsupported | Executable and hooks unverified |

## Stage 1 — discovery

- [x] Read supplied hook documentation URLs; limitations above.
- [x] Inventory available installed surfaces and record known versions.
- [x] Provide isolated probe setup and sanitized structural logging in scripts/create-agent-probe.mjs and scripts/agent-probe.mjs. The probe also emits redacted fixture candidates. Synthetic privacy tests in packages/adapters/tests/agent-probe.test.ts.
- [ ] Verify installed Cursor version and real hook payloads.
- [ ] Verify Antigravity App real hook payloads.
- [ ] Verify Antigravity IDE installed version and real hook payloads.
- [ ] Verify Antigravity CLI version and real hook payloads.
- [ ] Capture real file edits, shell changes, deletions, failures and cancelled turns on each surface.
- [ ] Save reviewed sanitized real fixtures. The probe emits field types, bounded flags and pseudonymous IDs only. It does not retain payload values, commands, prompts or paths.
- [ ] Verify neutral hook responses and approval behavior on each surface. Cursor permission hooks are intentionally omitted from the probe until a neutral response is established. This leaves before-state and prompt boundaries unverified.
- [ ] Verify duplicate Cursor and Claude hook delivery.

## Stage 2 — shared contract

- [x] Extend the existing validated event contract with distinct new surface IDs and a bounded agent version. It carries project/workspace, session, turn, action and event IDs.
- [x] Require versions and turn IDs for new surfaces, and reject new sources at the live receiver until verified. Tests in packages/adapters/tests/events.test.ts.
- [ ] Connect real normalized events to the capture engine and prove durable before/after receipts.

## Stage 3 — Cursor

- [ ] Group all actions under one prompt.
- [ ] Save a verified before state before supported actions continue.
- [ ] Capture after state without treating afterFileEdit as a before state.
- [ ] Deduplicate Cursor and Claude hook deliveries.
- [ ] Verify failure and cancellation handling with real payloads.

## Stage 4 — Antigravity

- [ ] Group multiple invocations into one user turn.
- [ ] End only when the agent is fully finished.
- [ ] Bound transcript reads to the current conversation within the correct surface data directory.
- [ ] Display Prompt unavailable for unknown formats or unsafe paths.
- [ ] Verify App, IDE and CLI independently.

The unused transcript guard in packages/adapters/src/antigravity-transcript.ts
checks the documented surface and conversation path, rejects links and oversized
files, and requires a separately verified decoder. Synthetic security tests are
in packages/adapters/tests/antigravity-transcript.test.ts. No transcript format
or live prompt extraction has been verified.

## Shared safety

- [ ] Prove hooks never grant permissions or bypass approvals.
- [ ] Prove closed/failed Flashback lets the agent continue and marks capture incomplete.
- [ ] Prove unconnected folders are ignored and overlapping chats and workspaces do not mix.
- [ ] Preview exact configuration changes, retain encrypted backups, preserve unrelated hooks and remove only owned entries.
- [ ] Clearly mark cloud and remote agents unsupported.

## Stage 5 — app and CLI

- [ ] Connect, disconnect, test connection and show status for Cursor in desktop and CLI.
- [ ] Connect, disconnect, test connection and show status for each Antigravity surface in desktop and CLI.
- [ ] Display tested versions.
- [ ] Integrate Keep This Working and Keep Both or explain why disabled.
- [ ] Integrate timeline and rewind or explain why disabled for incomplete captures.

## Stage 6 — proof

- [ ] Unit and desktop tests use reviewed real sanitized fixtures.
- [ ] Test duplicate, missing and out-of-order events.
- [ ] Test closed app, broken config and unknown versions.
- [ ] For each surface verify real edit, shell change, delete, restart, rewind, selective rewind and disconnect.
- [ ] Verify existing Codex and Claude Code behavior.
- [ ] Verify V1 history opens after upgrade.
- [ ] Run npm run check three consecutive times after the last code change.

## Stage 7 — release preparation

- [ ] Bump minor version after integration is ready.
- [ ] Update README, support table, limitations and release notes with evidence.
- [ ] Build both Windows executables and checksums.
- [ ] Test clean installation and upgrade on a clean machine or runner.
- [ ] Commit locally. No push, tag or release without approval.

## Collect real evidence

Run the following from the project checkout with Node installed. Each command creates a fresh disposable folder and prints its path. Review its generated hook configuration before opening it in the corresponding local agent.

~~~powershell
node scripts/create-agent-probe.mjs cursor
node scripts/create-agent-probe.mjs antigravity-app
node scripts/create-agent-probe.mjs antigravity-ide
node scripts/create-agent-probe.mjs antigravity-cli
~~~

Use only a locally installed surface. Record its version from About or its version command. If a surface is unavailable, leave it unverified.

1. Open the generated folder in the matching local agent. Trust the workspace only if you choose to after reviewing the hook configuration. Do not change permission settings.
2. Ask the agent to change sample.txt from before to after.
3. Ask it to create a second file with a shell command, then delete that second file. Use only disposable files.
4. Ask for a command that fails without changing files. Start another turn and cancel it.
5. Inspect .flashback-probe/events.jsonl in that folder. It contains structural summaries and redacted fixture candidates. Note which actions produced entries and whether the agent requested normal approvals. Share only reviewed sanitized output. Never share the probe-salt file, raw prompts or commands.
6. Repeat separately for each available surface. Keep the folders until the sanitized summaries have been reviewed. If no events appear, record that result and the surface version.

The probe is diagnostic only. Its synthetic tests do not establish adapter support. Cursor permission hooks are not installed by this probe, so its output cannot establish a verified before state.
