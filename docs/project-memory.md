# Project Memory in 1.0.1

## How it works

1. Choose a project in Flashback. Memory lives in that project's encrypted vault folder.
2. Open **Memory** to see three linked Markdown documents. **Context** holds your goal and notes. **Progress** lists recent checkpoint changes, observed commits and the latest available agent report. **Decisions** holds your decisions and reasons.
3. Edit Context or Decisions in the app and save. Progress is generated from recorded history. Notes follow checkpoint ancestry when you rewind or continue on another Flashback branch.
4. Connect Codex or the supported Claude Code version using the existing connection flow. At the next prompt, the hook can receive a bounded summary of the current memory. Turn off **Share a summary** in Memory to keep it local.
5. Use **Export Markdown files** to create a new folder of ordinary linked .md files. Flashback asks before exporting because those files are plaintext. Exports are copies and do not stay synchronized.

## Implementation plan

1. Store project memory using the existing Windows-protected vault key and atomic encrypted metadata writes.
2. Build linked Markdown views from checkpoint ancestry, agent reports and editable notes.
3. Refresh on recorded changes, restores and local Git observations. Keep unknown ancestry unknown.
4. Supply bounded context through the existing authenticated Codex and Claude Code hook responses.
5. Add a simple Memory screen, explicit export and a sharing control.
6. Test encryption, restart, branching, stale edits, hook delivery and read-only Git observation.

## Privacy and limitations

- The project vault contains a memory folder with encrypted memory.enc. The app displays Markdown documents from that record. Plain .md files are created only by explicit export.
- Notes, file names, short request excerpts and short agent-reported summaries can contain private information. Common credential patterns are filtered from generated excerpts and shared text, but filtering cannot recognize every secret. Review notes before sharing or exporting. Connected agents may send shared context to their model provider.
- The agent report is a short excerpt of the final message when the hook supplies one. It is not an independent verification of the agent's claims. Flashback does not infer decisions the agent did not report.
- Only the current checkpoint ancestry contributes to generated progress. A file-only or otherwise unlinked restore can leave the current ancestry unknown. Flashback does not guess it.
- Local Git is read only. Flashback observes commit IDs and does not modify Git or claim that a commit exactly matches a checkpoint. Polling can miss commits when the app is closed, a branch is rewritten, or more than 100 commits occur between observations. Such gaps are marked where detectable.
- Only local Codex and the supported Claude Code hook integrations share memory. Cursor, Antigravity and other agents can use file-only watching where available. Their changes have unknown attribution and they do not receive automatic hook context. Cloud and remote sessions are unsupported.
- Memory is bounded to recent checkpoint summaries and a short agent context. Checkpoint history remains available separately.
