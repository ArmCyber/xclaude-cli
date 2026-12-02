# Changelog

## 0.3.0 (2026-12-01)

- `xclaude rename <name> <new-name>` renames an account. Its folder moves to the new name with its settings and defaults, and on Linux its login; its tmux sessions follow. On macOS the login is tied to the folder's path, so the account is logged out first, after a confirmation, and logs in again. It refuses while anything still runs in the account, and like `rm` it leaves a folder of links under the old name, so old conversations can still open their saved long outputs.
- An account named `rename` from an earlier version still loads: `doctor` points it out, and `xclaude rename rename <new-name>` renames it.
- Knows Claude Code's new `config.json` entry (2.1.333): it stays per account without a note at launch, and `rm` deletes it with the account's other state.

## 0.2.2 (2026-10-27)

- Accounts save Claude's auto memory straight into `~/.claude`, the folder plain `claude` uses, so saving a memory no longer asks for permission, in auto mode or any other. From Claude Code 2.1.280 on, a save through an account's link into `~/.claude` waited for a person's yes. Plan mode in an account still asks before it saves a plan file.
- Subagents with `memory: local` keep that memory in `~/.claude/projects/<project>/agent-memory-local/` in accounts, instead of the project's `.claude/agent-memory-local/`.
- Brings 0.2.1's changes to npm too: 0.2.1 was tagged but never published.

## 0.2.1 (2026-10-20)

- Accounts no longer get a claude.ai login from the shell (`CLAUDE_CODE_OAUTH_TOKEN` and the variables that provision one). Claude Code used it in place of every account's own login, so one ended subscription stopped them all. `main` still gets it.
- A launch says once per account what it left out, and when `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, a cloud provider or `ANTHROPIC_PROFILE` may stand in for the account's login. `doctor` lists them under Environment.
- `ls`, `doctor` and `add` name the credential in use when it isn't a claude.ai login, and `add` no longer reports such accounts as sharing a login.

## 0.2.0 (2026-10-19)

- Accounts can take what `~/.claude/settings.json` sets, at every launch, keeping their own changes. `env`, credential helpers and forced-login settings stay per account, and `~/.claude/settings.json` is never written.
- Accounts that take it also get the plugins `~/.claude` has on and the MCP servers in `~/.claude.json` (passed with `--mcp-config`).
- An account's first launch in a terminal, or `add`, asks once whether it takes this. `add --inherit on|off` answers up front; `set <name> --inherit on|off|reset` changes it.
- `rm` keeps an account's own `CLAUDE.md` and files xclaude doesn't know.
- Knows Claude Code's new `remote-control` entry.

## 0.1.4 (2026-10-12)

- Plugins installed under another login show in each account's `/plugin`, turned off.

## 0.1.3 (2026-10-12)

- A daily update check: a one-line note when npm has a newer xclaude (`XCLAUDE_NO_UPDATE_CHECK=1` turns it off).

## 0.1.2 (2026-09-27)

- The first version in this repository: accounts (`add`, `set`, `ls`, `rm`, and `main` for the `~/.claude` login), conversations, history, memory and personal content shared through links into `~/.claude`, the account picker, `tmux` sessions, shell completion and the guard, and `doctor`.
