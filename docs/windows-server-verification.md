# Windows Server verification

The Windows Server clean-install verification workflow runs on a standard
GitHub-hosted Windows Server 2025 runner. Open the repository's Actions tab,
select **Windows Server clean-install verification**, and open a run's
summary for its commit, OS, check results and completed clean-install steps.
The job runs the full check three times on the same commit, builds the
setup and portable executables and a synthetic older installer, and checks
their embedded payloads and hashes. About shows the build commit.

The clean-install test runs only on a fresh GitHub-hosted Windows runner
and refuses an existing Flashback installation or vault. It hides Node
from the application PATH, uses disposable project data, and exercises
the real installer and uninstall dialogs. The synthetic 0.9.0 fixture uses
the same source with older version metadata. It tests installer replacement
and history preservation, and does not establish compatibility with a
historically different release. The runner is a Windows Server environment
and does not establish Windows 11 desktop compatibility. Native dialog
automation can depend on the runner's desktop session. A failed or
unavailable dialog check remains unverified.

## Signed-in agent test

The live Keep Both test runs on a Windows PC with the tested Claude Code
version installed and signed in through Claude.ai. It creates a disposable
local web app and reviews the generated Flashback hooks before running
Claude Code with local project settings and Read and Edit tools. It exercises
real edits, two protected checks, the fix, undo and restart. It does not
verify the interactive hook-trust dialog. It does not run in CI or use an API key.
The script refuses a managed or other API key. If it refuses, use Claude
Code's `/login` flow to select a Claude subscription account, then check
`claude auth status` before retrying. No credits are purchased by the test.

An alternative is `--run-signed-in --codex` with a ChatGPT sign-in.
That mode uses the workspace-write sandbox, reviews the generated hooks,
and authorizes them for the one invocation. It leaves the interactive
hook-trust flow unverified. Use `--connect-only` to check the connection
without requesting a model turn.
Running it consumes the signed-in account's available usage allowance.

After building, explicitly opt in with
`node scripts/windows/real-agent-keep-both.mjs --run-signed-in`.
Only the final structured result is suitable for publication. A failure
leaves the live test unverified. Use the normal app and reviewed hooks for
an interactive trust test.
