# Flashback V1 for Windows

Flashback records encrypted local checkpoints and helps you review and undo
AI coding changes. Keep This Working protects selected local web-app actions.
Keep Both searches for a change that preserves the selected checks and asks
for confirmation before applying it.

## Install

Download `Flashback-Setup.exe` for a current-user installation, or
`Flashback-Portable.exe` to run without installing. Download
`SHA256SUMS.txt` and compare the SHA-256 of the executable with its entry.
The executables are unsigned. Checksums do not establish publisher identity.

Close Flashback before installing an update. Portable history remains tied to
the Windows account and computer. Moving the portable executable may require
reconnecting its hooks.

## Start safely

1. Open Flashback and follow the first-launch tutorial.
2. Select a disposable project and connect a supported local agent.
3. Review the proposed hook settings and trust them in the agent when prompted.
4. Make a small test edit and confirm the turn and its before/after checkpoints.
5. Inspect the preview before confirming any rewind or Keep Both fix.

Keep independent backups. Protected web-app actions replay real actions, so use
test data. A local app server may still contact external services.

## Supported agents

- Codex CLI 0.180.0-alpha.5 native patch capture was verified through Keep Both
  and undo. Desktop native patch capture was tested separately. Shell and
  other tool actions require their own verification.
- Claude Code 2.1.104 local hooks were tested for Read, Edit and Write using a
  scripted model endpoint. Other versions and actions require verification.
- Antigravity has no native Flashback adapter. File watching can record
  changes as source unknown, without verified turn attribution.

## Verification and limits

Windows Server verification covered clean installation, portable launch,
restart, a synthetic older-version upgrade preserving history, and
keep-history uninstall. The interactive history-deletion dialog remains
unverified. Three consecutive full checks passed. See
[Windows verification](windows-server-verification.md).

Capture requires Flashback and the local agent hooks to be running. Missing
or ambiguous events can block turn rewind. Excluded files cannot be restored.
Checkpoints are collected over time. Path checks do not defend against a
malicious process swapping paths during a scan or write. Keep Both has a
bounded search and can miss a valid fix.
