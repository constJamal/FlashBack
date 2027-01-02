# Flashback

Flashback is a Windows desktop app for reviewing and undoing AI coding changes while keeping independent later edits. It stores encrypted checkpoints locally and can replay protected actions in a local web app.

**V1 is an initial Windows release.** Use a disposable project first and keep independent backups. Capture and rewind depend on the supported agent hooks and the files included in your checkpoints. The source checkout includes the 1.0.1 Project Memory feature described below.

## Download and install

Open the [latest release](https://github.com/constJamal/FlashBack/releases/latest) and download `Flashback-Setup.exe` for a current-user installation or `Flashback-Portable.exe` to run without installing. Download `SHA256SUMS.txt` and compare the file hash before running it.

~~~powershell
Get-FileHash .\Flashback-Setup.exe -Algorithm SHA256
~~~

The executables are unsigned. The checksum helps detect a changed download, but does not establish the publisher's identity. Only run files from a source you trust.

Keep Flashback closed while installing an update. Portable history remains tied to the Windows account and computer. Moving the portable executable may require reconnecting its hooks.

## Agent support

| Agent | V1 support |
| --- | --- |
| Codex | Local hooks are supported. A signed-in Codex CLI native patch was verified through capture, Keep Both and undo. Desktop native patch capture was tested separately. Shell actions and other tool types may remain unverified. |
| Claude Code | Local hooks are supported for the tested 2.1.104 version. Read, Edit and Write hook behavior was tested with a local scripted model endpoint. Other versions and actions need verification. |
| Antigravity | No native Flashback hook adapter is included. File watching can record changes as source unknown. It cannot establish turn attribution or guarantee turn rewind. |

For other agents, use file-only watching and review the capture status. Connect only one supported agent per project. Keep Flashback running while the agent edits.

## Install and run

To build from source on Windows, install Node.js 22.12 or newer and npm. PowerShell 7 (pwsh) is required for the full development test suite. Windows PowerShell and the .NET Framework compiler are used for packaging.

~~~powershell
git clone https://github.com/constJamal/FlashBack.git
cd FlashBack
npm ci
npm exec -- install-electron
npm run dev
~~~

The development window opens locally. Close it and press Ctrl+C in the terminal to stop the development runner.

To build Windows executables from the checkout, run

~~~powershell
npm run package:win
npm run verify:win
~~~

The build uses the Windows .NET Framework compiler and writes Flashback-Setup.exe, Flashback-Portable.exe and SHA256SUMS.txt to release/. The executables bundle the runtime. Install with the setup executable for the current Windows user, or run the portable executable without installing. They are unsigned. Check the SHA-256 against a trusted copy of the checksum file before running. A checksum alone does not establish who produced the file.

Portable history remains tied to the Windows account and computer. Moving the portable executable may require reconnecting its hooks. Keep the app closed while installing an update. Updates are downloaded and installed manually.

## First launch

The app shows a three-step tutorial on first launch. Select **Tutorial** to reopen it later.

1. Choose a disposable project folder.
2. Connect Codex or the supported Claude Code version. Review the proposed hook settings and trust the entries in your agent when required.
3. Make a small test edit in the agent, then select **Test connection**. Confirm that a complete turn appears before relying on capture.

The tested versions are Codex CLI 0.180.0-alpha.5 and Claude Code 2.1.104. A waiting or incomplete status means protection has not been verified. File-only watching is available for other local agents and labels changes as source unknown.

## Review and undo

- Home lists recent prompts. Select **Undo this** on a complete turn, inspect the preview and confirm only if the proposed changes are correct.
- If later edits conflict, review the choices and keep the current file or restore the earlier content only when safe. Run your project tests after a rewind.
- **History** shows checkpoints, branches, file contents and differences. Viewing history leaves project files unchanged. Restore and undo require confirmation.
- **Agent activity** shows recorded turns and capture gaps. Missing or overlapping history prevents unsafe turn and session rewind.

## Project Memory

Open **Memory** after choosing a project. Context, Progress and Decisions are linked Markdown views stored in the encrypted project vault. Edit Context and Decisions in the app. Progress updates from recorded checkpoints and available agent reports. Rewinding follows the selected history.

Connected Codex and supported Claude Code chats can receive a short memory summary at the next prompt. Turn off sharing in Memory if you want notes to stay local. Other agents do not receive automatic hook context. Export Markdown creates readable, unencrypted copies in a new folder after confirmation. See [Project Memory](docs/project-memory.md) for privacy, Git observation and limitations.

## Keep This Working

1. Open **Keep this working** and enter the start command and local address for your web app. Allow the command when prompted.
2. Use test data in the protected window. Perform the action, Alt-click its visible success message and select **Protect** after the baseline passes.
3. After a recorded turn breaks the action, protect the new feature too. Select **Fix · Keep Both**, review the proposed diff and confirm. Flashback reruns the protected checks and offers undo.

Replays perform real actions. The browser is restricted to the local address, but the app server can still contact external services. Use test accounts and data. A passing check only confirms the actions you selected.

## Command line

Keep the desktop app open. From a development checkout, use

~~~powershell
npm run flashback -- --help
npm run flashback -- connect . --agent codex
npm run flashback -- status
npm run flashback -- history
npm run flashback -- undo
npm run flashback -- disconnect
~~~

For an installed or portable executable, pass --cli followed by the command, for example

~~~powershell
.\Flashback-Portable.exe --cli --help
~~~

Commands go through the desktop app. Undo requires a preview and confirmation. The run command can watch a project for another local agent without claiming prompt attribution. See --help for syntax.

## Storage and privacy

The vault is under %LOCALAPPDATA%\Flashback\vault. Windows account protection protects keys, and checkpoint content and sensitive metadata are encrypted. Use the app to inspect storage, pin checkpoints, change retention and preview cleanup. Cleanup requires confirmation. Excluded files cannot be restored. Keep backups outside Flashback.

Hook connection changes project agent settings after a preview and saves a backup. Review the changes before accepting. Disconnect removes Flashback's recorded entries. Avoid recording real credentials in protected actions.

## Limitations

- Windows Server clean install, portable launch, synthetic upgrade and keep-history uninstall passed. The interactive history-deletion dialog remains unverified. See [Windows verification](docs/windows-server-verification.md).
- Capture requires supported hooks and the app to be running. Offline or ambiguous changes may be incomplete or attributed to an unknown source.
- Real Codex shell read and edit capture remain unverified. Cursor and Antigravity hooks are unsupported. Other versions, WSL and remote environments are not certified.
- Checkpoints are collected over time. Path checks do not protect against a malicious process swapping paths during a scan or write.
- Keep Both searches a bounded set of changes and can miss a valid fix. Passing checks cannot guarantee application correctness.
- Browser isolation does not sandbox the app server. Portable history cannot be transferred to another Windows account or computer.
- Release executables are unsigned. Update checks require a configured public GitHub repository and downloads are manual.

## Development and verification

~~~powershell
npm run typecheck
npm test
npm run test:desktop
npm run check
~~~

Desktop tests use disposable folders.  Review the limitations above before using real project data.
# Windows verification

See [Windows Server verification](docs/windows-server-verification.md) for
the clean-install workflow, its limitations and the opt-in signed-in agent test.
