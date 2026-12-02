# xclaude architecture

How xclaude works, for anyone changing it; a change to behavior updates it in the same commit. What it says about Claude Code was checked against the real Claude Code (2.1.283) on Linux and macOS, except two things that are still assumptions: `--chrome` in two accounts at once, and `/ide` in an account session finding an editor that runs as plain `claude`. Accounts saving memory without a permission question (F30, F31) was read in the 2.1.308 binary and tried with a real account in 2.1.311 on Linux; spike 15 checks it. Code references are to `src/`.

## 1. The idea in one paragraph

Claude Code keeps everything, including the login, in one config dir, `~/.claude` by default, or `$CLAUDE_CONFIG_DIR`. The only documented way to run several claude.ai logins is one config dir per login. xclaude gives every account its own config dir, `~/.xclaude/accounts/<name>`, and inside it links the directories that hold conversations and personal content to `~/.claude`, the shared store. Two logins can run at once, each with its own credential and background supervisor, while they read and write the same transcripts, history, skills and plugins. Plain `claude` keeps using `~/.claude` directly, so nothing has to move.

## 2. Layout

```
~/.claude/                          shared store; also plain claude's config dir (the main identity)
~/.xclaude/                         $XCLAUDE_HOME
├── config.json                     accounts, defaults, share overrides, guard, tmux options (0600)
├── state.json                      last account per dir, seen unknown entries, plugins listed as off or turned on, accounts told how to choose inherit, installed version (0600)
├── cache/claude-help.json          parsed `claude --help`, keyed by binary path + mtime + size
├── cache/update-check.json         the latest xclaude on npm and when it was checked (§12)
├── shell/init.bash, init.zsh       generated shell integration
├── locks/store                     the store-wide repair lock (a directory)
├── inherit/<name>.json             ~/.claude/settings.json as last merged into <name> (§8, 0600)
├── inherit/<name>.mcp.json         ~/.claude.json's MCP servers, passed to <name> with --mcp-config (§8, 0600)
└── accounts/<name>/                CLAUDE_CONFIG_DIR of <name> (0700); moves only with rename
    ├── .credentials.json, .claude.json, settings.json, jobs/, daemon/, …   per account
    ├── CLAUDE.md                   import stub, while ~/.claude/CLAUDE.md exists
    ├── history.jsonl → realpath(~/.claude/history.jsonl)
    └── projects → realpath(~/.claude/projects)            (one link per shared directory)
```

**Notation.** `A` is an account's config dir, `S` the store (`~/.claude`) and `E` one shared entry, so `A/E` is, say, the account's `projects` and `S/E` the store's.

**`config.json`** is created on the first real command (never by `help` or `--version`) and written atomically:

```json
{
  "version": 1,
  "main": { "enabled": false, "model": null, "effort": null, "args": [] },
  "accounts": {
    "personal": { "model": null, "effort": null, "args": [] },
    "acme": { "model": "opus", "effort": "max", "args": ["--chrome"] }
  },
  "share": { "add": [], "remove": [] },
  "guard": false,
  "tmux": { "statusRight": true },
  "claudePath": null
}
```

- `add`, `set`, `rm`, `rename`, `set main --enable|--disable` and `guard on|off` edit it; the rest is edited by hand. `main` is reserved and can't be an account name, and neither can a command's name; an account already in the config under a name a later version made a command (`rename`) still loads, `doctor` warns that `xclaude <name>` now runs the command, and `rename` gives it another name. An account's `"inherit"` says whether it takes `~/.claude`'s settings, plugins and MCP servers (§8): `true` or `false` once it was asked (`add`, or its first launch in a terminal) or set with `set <name> --inherit on|off`; absent until then, which takes nothing.
- `share.add` lists extra directory names to share, meant for entries xclaude doesn't know yet (the unknown-entry notice suggests it). Per-account entries are refused whatever their letter case (macOS volumes are case-insensitive, so `Jobs` is `jobs`), and so are names that look like files. `share.remove` stops sharing a built-in entry: the account's link becomes an empty real directory (an empty `0600` file for `history.jsonl`), and the content stays in the store.
- `claudePath` pins the `claude` binary (`XCLAUDE_CLAUDE_PATH` does the same for one run). `tmux.statusRight: false` leaves tmux's status bar alone.
- `state.json` (managed, and losing an update is harmless) holds the last account per directory, the last one used, the unknown entries already reported, the plugins xclaude listed as off or turned on in each account's settings (§8), the accounts already told how to choose whether they take `~/.claude`'s setup (§8), and the installed version.
- Other environment variables: `XCLAUDE_HOME` moves `~/.xclaude`; `XCLAUDE_SWITCHES="name=1,name=0"` overrides the switches (§3) for one run; `XCLAUDE_MANAGED_SETTINGS_DIR` points `doctor` at another managed-settings directory (tests use it); `XCLAUDE_NO_UPDATE_CHECK=1` turns the update check off and `XCLAUDE_UPDATE_URL` replaces its registry URL (tests use both, §12).

- **Removed accounts** (`link/leftover.ts`): `rm` deletes an account's login, settings and caches but keeps its links, because Claude Code records paths through the config dir it ran under, like saved tool outputs (`rename` leaves the same leftover under the old name). It also keeps what the account made itself, so nothing is lost: its own content under a shared name (its own skills while `skills` isn't shared), a `CLAUDE.md` with more than the stub (`/memory` writes there), and entries xclaude doesn't know (a statusline script, say). `rm <name>` on the leftover, or `rm --leftovers`, deletes it after a confirmation, re-checked afterwards, and only while it holds nothing but links and no tmux session of that account runs. Any other folder in `accounts/` (one holding a login or an interrupted merge, a name that couldn't be an account's, a symlink) is never deleted; `doctor` points it out, and `add` takes a valid one back.
- **Renamed accounts** (`commands/rename.ts`): `rename <name> <new-name>` moves the whole folder with one `rename(2)` onto a name that doesn't exist, so the account keeps its settings, its own files and, on Linux, its login (`.credentials.json`, F1). Before anything changes:
  - The new name must be a valid, unused account name. Its folder must not exist, or be a removed account's leftover holding only links, which is deleted first: the account brings the same links, so paths recorded through it keep working.
  - Nothing may still run under the folder: a session that kept the old path would write its login and `.claude.json` into the old name's folder, and a token refresh there would leave the moved login unusable. `claude/running.ts` finds every process whose environment sets `CLAUDE_CONFIG_DIR` to the folder in any spelling (a trailing slash, through links), so Claude Code, its background sessions and supervisor and what they started all count; it reads `/proc` on Linux and `ps -E` on macOS, the user's own processes only. When it can't read them, only `-y` goes on. The supervisor isn't stopped for you, since `daemon stop` ends background sessions too.
  - On macOS the login is a Keychain entry keyed to the folder's path (F21), so it can't follow the folder. After a confirmation (or `-y`), the account is logged out under the old path first, as `rm` does, so the entry doesn't linger for a later account of the old name; it logs in again under the new one. Only the saved login counts for that question: the check leaves out credentials in the shell (F29). xclaude never writes to the Keychain itself, and `CLAUDE_SECURESTORAGE_CONFIG_DIR` isn't a way out: it would tie the account to its old name for good, and move `.credentials.json` there too.

  Then the config gets the new name in the same place in the order (a failed write moves the folder back), and the rest follows: a leftover of links under the old name (`rm <old name>` deletes it), `inherit/<name>.json` (moved with a hard link, never onto an existing file), the `--mcp-config` file (dropped; the next launch writes it), every mention in `state.json` (after dropping what a former account of the new name left there) and the tmux sessions (§10). It says so when the account's `settings.json` still names the old folder, a statusline script say, since that folder now holds only links.
- **Account folders are real folders:** one that's a symlink, or that is or holds the store, is refused by every repair, `add` and `rm`, since working through it would reach into `~/.claude` or wherever it points.
- **The config dir string is literal** (`core/paths.ts`): `path.join(<xclaude home>, "accounts", <name>)`, never `realpath`ed and never with a trailing slash. On macOS the Keychain entry is keyed to a hash of that exact string, so a different spelling is a different login.
- **Links point at real paths:** `realpath(~/.claude/E)`. If `~/.claude/skills` is itself a symlink (dotfiles), the account links straight to its target, so no link points at another link. A link to the literal `~/.claude/E` is also accepted.

## 3. The share table (`link/table.ts`)

| Shared as directory links | Why |
|---|---|
| `projects` | transcripts, subagent transcripts, tool results, auto memory: the core of continuing a conversation elsewhere |
| `sessions` | the registry of running sessions; lets Claude see a conversation open under another account |
| `session-env`, `file-history`, `tasks`, `todos`, `teams`, `plans` | per-session state that belongs to the conversation, e.g. `/rewind` checkpoints |
| `paste-cache`, `image-cache`, `uploads`, `downloads`, `debug` | content referenced from transcripts |
| `chrome` | Chrome integration files (two accounts at once untested; the `shareChrome` switch makes it per account) |
| `skills`, `agents`, `commands`, `rules`, `output-styles`, `themes`, `workflows`, `hooks`, `agent-memory`, `memory`, `plugins` | personal content; `memory` only while `~/.claude/memory` exists |

- `history.jsonl` is shared as a **file link**. It's appended to under a lock on its resolved path and never rewritten through the link (§6).
- `CLAUDE.md` is shared through an **import stub** (§7).
- **Memory** lives in `projects` (auto memory) and `agent-memory` (`memory: user` subagents), but accounts write it straight into `~/.claude`, as plain claude does, not through these links (§9, step 5): Claude Code would ask a person before every memory write through a link (F30).
- **Never shared (invariant 4 in `CLAUDE.md`):** `.credentials.json`, `.claude.json(.backup)`, `settings.json`, `settings.local.json`, `keybindings.json`, `remote-settings.json`, `policy-limits.json`, `jobs`, `daemon`. `share.add` refuses them in any letter case (macOS volumes are case-insensitive), and refuses names that look like files. `settings.json` still takes what `~/.claude/settings.json` sets, through the merge in §8, never the other way.
- **Per account:** the above plus caches and process state (`backups`, `cache`, `shell-snapshots`, `stats-cache.json`, `usage-data`, `ide`, and everything else in Appendix A). `ide` isn't linked because Claude Code already scans `~/.claude/ide` when `CLAUDE_CONFIG_DIR` is set (seen in the binary; untested with an editor).
- **Switches:** `sessions`, `history.jsonl`, `skills`, `chrome` and `ide` follow switches (`switches.ts`), whose defaults the spike suite (`spikes/`, run against the real Claude Code) settled; `XCLAUDE_SWITCHES` overrides them for one run. `share.add` and `share.remove` come from the config. An entry that stops being shared becomes an empty real directory (or an empty `0600` file) in the account, and its content stays in the store.

## 4. The link engine (`link/repair.ts`)

It runs on every account launch, in `add`, `rm` and `doctor --fix`, and never for the main identity.

**Classification.** Each shared entry of an account gets one state: `ok`, `missing`, `store-missing` (a correct link whose target vanished), `link-elsewhere`, `real-dir`, `real-file` (history), `wrong-type`, `store-wrong-type`, `optional-absent` (`memory`) or `unshare`. The launch fast path takes well under a millisecond (0.1–0.3 ms measured): one `readdir` plus a few syscalls per entry, and no lock when everything is `ok`.

**Actions**, all under the store-wide lock `~/.xclaude/locks/store`:
- `missing` → create the store entry if needed, then `symlink`. `EEXIST` means someone was faster, and the entry is classified again.
- `store-missing` → recreate the store entry.
- `link-elsewhere` → reported; only `doctor --fix` replaces it (atomically: a temp link renamed over the old one).
- `real-dir` → directory merge (§5). `real-file` → history merge (§6).
- `unshare` → an empty directory, or an empty `0600` file swapped in atomically for `history.jsonl`.
- `wrong-type` and `store-wrong-type` → reported; a person has to decide.
- A store entry that resolves into an account dir is refused. It would make every account's link point at one account's copy, or at itself.

**Locks** (`core/lock.ts`) are `mkdir` locks, the same scheme as proper-lockfile. The holder refreshes the mtime; others take a lock over once it's stale (store lock: 30 s; history locks: 10 s, like Claude Code's). Ownership is checked by comparing the mtime with the one the holder last set. A launch waits at most 2 s for the store lock and otherwise skips repairs (the next launch retries). A holder that finds its lock taken over stops.

**Problems** are printed at launch (`xclaude: acme/skills links to …`), never fatal: Claude still starts.

## 5. Directory merge (`link/merge.ts`)

Used when a real directory sits where a link belongs, e.g. after `share.add`, a new release that shares a new entry, or something that replaced a link. **Link first, swap second**, so a running session of the same account keeps writing to the same inodes:

1. **Link pass** (`linkTree`), while `A/E` is still in place: `mkdir` for directories, a hard `link` for files, a recreated `symlink` for symlinks, all into `realpath(S/E)`. Nothing is moved or replaced. `link` fails with `EEXIST` rather than overwrite, which also catches case-only clashes on macOS. On a clash, the same inode (an interrupted earlier run) or identical content means nothing to do; different content gets `<name>.xclaude-conflict-<account>-<timestamp>`.
   - Any failure (`EXDEV` across filesystems, `EACCES`/`EPERM`/`EROFS` on a read-only store entry, …) undoes exactly what this pass created, checked by inode or link target, and leaves `A/E` untouched.
2. **Swap:** `rename A/E → A/.xclaude-merge-E-<ts>-<pid>-<n>`, then `symlink A/E → realpath(S/E)` at once. If a running session re-created `A/E` in between (`EEXIST`), that one is set aside too. Any other failure renames the aside back.
3. **Empty the aside** (`moveTree`): entries the link pass placed are just unlinked (the store has the same inode); anything created between the passes is moved with `link` + `unlink`, under the same clash rules. One exception to "never replace": when the account rewrote a file (a new inode) after the link pass, while the store name still holds exactly the inode this merge created, the newer version takes the name and the older one is kept as a conflict copy, so the account doesn't go back to its old file and nothing is lost.
4. Remove the empty aside, and print one summary line.

Apart from that exception, `rename` never moves content onto a name, because it silently replaces an existing file. Open file descriptors keep working, since `link` keeps the inode. An aside left by a crash is resumed by the next repair: identical inodes drop, anything else moves. If the entry is no longer shared by then, the content moves back into the account's own directory.

## 6. History merge (`link/history.ts`)

Claude Code appends each prompt to `history.jsonl` while holding a proper-lockfile lock on the file's **resolved** path (stale after 10 s). The merge takes the same locks:

1. Take the account's lock, `A/history.jsonl.lock`, and keep it fresh until the very end.
2. Hard-link `A/history.jsonl` to an aside, so its content survives the swap.
3. Swap in the link atomically: a temp symlink renamed over the file. From now on appends lock and write the store's file.
4. Take the store's lock at `realpath(S/history.jsonl) + ".lock"`.
5. Merge: drop exact duplicate lines, order by `timestamp` (entries without one stay after their predecessor), write a temp file with `fsync`, and rename it over the store's file. Abort, keeping the aside, if either lock was taken over.
6. Release the store's lock and remove the aside.
7. Release the account's lock **last**. A writer that resolved the old path before the swap waits for it and then appends through the link after the rewrite.

A resumed aside is merged again; duplicates drop, so that's harmless. The concurrent-writer test runs a real proper-lockfile writer during the merge and checks that every line it reported as written appears exactly once, with and without retries.

## 7. The CLAUDE.md stub (`link/stub.ts`)

While `~/.claude/CLAUDE.md` exists, each account has a `CLAUDE.md` containing:

```
Shared instructions live in ~/.claude/CLAUDE.md, so edit that file.
@~/.claude/CLAUDE.md
```

From directories under `$HOME`, `~/.claude/CLAUDE.md` also loads through Claude Code's ancestor walk (F12). Everywhere else only the import loads it. The stub is removed only while it's still exactly the stub, and a differing file is never touched (`doctor` points it out, and `rm` keeps it).

## 8. Unknown entries, settings, plugins and path normalization

- **Unknown entries** (`link/unknown.ts`): names in an account dir that are in none of the share table, the per-account list or Appendix A stay per account. The first sighting prints one line and is recorded in `state.json`. Locks, `.xclaude-*`, `.DS_Store` and Claude Code's `*.tmp.*` files are ignored. `scripts/claude-state-entries.ts` diffs Appendix A against a new binary.
- **Settings from `~/.claude`** (`link/inherit.ts`): an account's `settings.json` is its own, but what `~/.claude/settings.json` sets (permission rules and their deny list, hooks, `autoMode`, retention, the rest) should hold under every login, and Claude Code reads user settings only from the config dir (F26). So on every launch, in `add` and in `doctor --fix`, each account that takes it (`"inherit": true`, below) gets what changed in `~/.claude/settings.json` since its last merge.
  - **Asked once** (`launch/inherit-question.ts`): an account takes nothing from `~/.claude` until it says so, so an update never changes an account by surprise. The first launch in a terminal of an account without `"inherit"` (and `add`, before it creates anything) shows what it would get, the `settings.json` keys that would change, the plugins that would turn on and the MCP servers, and asks with the picker; the answer goes into the config, and Esc cancels the launch. It isn't asked while `~/.claude` has nothing to give. A launch without a terminal leaves the account as it is and says once (remembered in `state.json`) how to choose; `add --inherit on|off` answers up front.
  - **Three-way:** the base, `inherit/<name>.json`, is `~/.claude/settings.json` as last merged. A value `~/.claude` didn't change since then stays as the account has it, deletions included; one the account didn't change follows `~/.claude`, deletions included. Lists (permission rules, hook groups, `autoMode` entries) merge as sets, objects key by key, and a single value both changed keeps the account's, with one line saying so. Without a base (a first merge, or a missing account `settings.json`) nothing can be told apart: lists are joined, objects merged, and the account's single values stay; nothing is removed.
  - **Per account:** `env`, the credential helpers (`apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`, `otelHeadersHelper`), `forceLoginMethod`, `forceLoginOrgUUID`, and `enabledPlugins`, which the next bullet manages, are never merged.
  - **Writes:** it plans without a lock and stops there when `~/.claude` has nothing new; otherwise it plans again under the store lock, writes `settings.json` atomically only if Claude Code didn't write it in between, then the base. A crash between the two repeats the merge, which changes nothing more. `~/.claude/settings.json` is read through a link (dotfiles) and never written. A broken one is reported and changes nothing; an account `settings.json` that's a link, unparsable or not an object is left alone.
  - **`set --inherit off`** merges against an empty `~/.claude`, which takes back what the account took and hasn't changed, then deletes the base. **`--inherit reset`** deletes the base and merges as the first time. `rm` deletes the base. `doctor` shows, per account, what's pending and which values the account keeps its own.
- **MCP servers from `~/.claude`** (`link/mcp.ts`): servers added with `claude mcp add --scope user` live in `~/.claude.json`, and each account has its own `.claude.json` (F1), so they're missing from every account. Writing them into an account's `.claude.json` would race Claude Code, which rewrites that file on its own. So a launch of an account that takes `~/.claude`'s settings passes them with `--mcp-config` (F28): `inherit/<name>.mcp.json` (0600) holds `~/.claude.json`'s `mcpServers` minus the names the account's own `.claude.json` defines, so the account's server of the same name wins. The file is rewritten only when it changes, and removed when there's nothing to pass; while either `.claude.json` can't be read, the last one is used. Subcommands don't get it, nor a session started with `--strict-mcp-config`. `set --inherit off` and `rm` delete it; `doctor` lists the servers each account gets.
- **Plugins from other logins** (`link/plugins.ts`): the plugin registry (`plugins/installed_plugins.json`) is shared, but which plugins are on is each account's `settings.json`, and `/plugin` lists as installed only the plugins those settings name (F25). A plugin installed under another login is therefore missing from Installed, so there's nowhere to turn it on (Discover still offers it, but installing there downloads it again). So on every launch, in `add` and in `doctor --fix`, each plugin with a user-scope record that the account's `enabledPlugins` doesn't name (ids compared without regard to case, as Claude Code does) is added, and one line says which: on when the account takes `~/.claude/settings.json` (above) and `~/.claude`'s `enabledPlugins` has it on, off otherwise. `state.json` remembers what was written, as off and as on. An entry still holding that value is xclaude's: in an account that takes `~/.claude`'s settings it follows `~/.claude` turning the plugin on or off, `set --inherit off` turns the ones it turned on back off, and once the plugin has no user-scope record left the entry is taken out again. An entry the user changed is forgotten, not touched. It plans without a lock, plans again under the store lock, writes the file atomically, and skips a `settings.json` Claude Code wrote in between. It leaves alone an account whose `plugins` isn't the store's, a `settings.json` that's a link, unparsable or not an object, and everything while the registry can't be read; while `~/.claude/settings.json` can't be read it turns nothing on or off. It only covers accounts: the `~/.claude` login's settings also act as project settings for sessions started in `$HOME` (§13), where an added `false` would turn the plugin off for the account too. `doctor` lists what the next launch would change.
- **Path normalization** (`link/normalize.ts`, off: another account loads a plugin fine after the installing account's dir is gone): rewrites `<xclaude home>/accounts/<name>/…` to `$HOME/.claude/…` in JSON string values of `plugins/installed_plugins.json` and `plugins/known_marketplaces.json`. It plans first, re-checks the file under the store lock, and skips a file Claude Code wrote in between.

## 9. Launch (`launch/`)

`xclaude <account> [args…]`:
1. Resolve the account (the grammar or the picker; `main` only when enabled).
2. Link engine (regular accounts only), problems printed, unknown entries noted, `~/.claude/settings.json` merged, other logins' plugins listed as off (§8). Before it, an account that hasn't said whether it takes `~/.claude`'s setup is asked, in a terminal (§8).
3. Find `claude`: `XCLAUDE_CLAUDE_PATH`, `claudePath`, the first `claude` on PATH whose real path isn't xclaude itself, then the fixed install locations. It's resolved every time, since auto-updates move the versioned file.
4. Arguments (`launch/args.ts`): if the first user argument is a Claude Code subcommand (the parsed `--help` plus a fallback list that includes the hidden `daemon`), the user arguments pass through unchanged. Otherwise `[--mcp-config=<file>] [account args] [--model M] [--effort E] [user args]`, the first for an account that takes `~/.claude`'s MCP servers (§8). Defaults are skipped when the user typed that flag, and user arguments come last, so they win. Account args that take values become `--flag=value`, one per value, so a variadic flag never swallows a prompt.
5. Environment: inherited, `CLAUDE_CONFIG_DIR` set (or removed for `main`), `CLAUDE_SECURESTORAGE_CONFIG_DIR` removed, `XCLAUDE_ACCOUNT` set. An account never gets a claude.ai login from the environment (`CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`, `CLAUDE_CODE_OAUTH_SCOPES`): Claude Code would use it before the account's own login (F29), which puts every account on one subscription, so when that one ends they all stop. `main` keeps it, as plain `claude` does, and a token meant for one account can go in that account's own `settings.json` `env`. The other credentials that come before a login (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`/`_VERTEX`/`_FOUNDRY`, `ANTHROPIC_PROFILE`) are passed on, since they're usually set on purpose and tools in the session may need them. The launch says once per account and variable what it left out and what may stand in for the login (`state.credentialNoted`), `doctor` lists both under Environment, and `ls`, `doctor` and `add` name the credential `claude auth status` reports when it isn't a claude.ai login. While `projects` and `agent-memory` are shared (and the `memoryInStore` switch is on), an account also gets `CLAUDE_CODE_REMOTE_MEMORY_DIR=~/.claude`, unless the shell sets it: Claude Code then keeps the account's auto memory and `memory: user` subagent memory in `~/.claude` itself, in the folders plain claude uses, under the same project key (F31). Through the account's links, every memory write would wait for a person's yes, even in auto mode (F30). `main` drops a value equal to `~/.claude`, since only an account session passes that one on. tmux never gets it (§10), `doctor` notes a different value set in the shell, and xclaude's own calls to claude (`auth status`, `auth logout`, `agents --json`) go without it, since they don't touch memory.
6. Record the account for the directory in `state.json`.
7. `process.execve(claude, [claude, …args], env)`. A failed execve aborts Node before v26.1, so it's used only for a binary or a `#!` script whose interpreter is an existing binary, read the way the kernel reads it (a CRLF `\r` stays part of the name). A text script without `#!` runs as `/bin/sh <script>`, as shells do, everywhere claude is started (glibc's `execvp` does that by itself, macOS's `posix_spawn` doesn't); anything else goes through the spawn fallback, and an empty file is refused. The spawn fallback (the `spawnFallback` switch) ignores SIGINT/SIGQUIT, forwards SIGTERM/SIGHUP and ends the same way the child did.

**The terminal is handed over untouched.** Node reopens a terminal it reads from as non-blocking, even on a mere `process.stdin.isTTY`, and the exec'd program would inherit that on fd 0. xclaude therefore uses `tty.isatty()`, writes with `fs.writeSync`, and reads picker keys from its own `/dev/tty` descriptor (paused and unref'd afterwards, not destroyed: Node's socket teardown would create `process.stderr` and reopen fd 2). A test compares the flags `claude` receives on fds 0–2 with a direct run.

**The picker** (`launch/picker.ts`) is a pure state machine with a renderer on stderr: ↑/↓ or j/k, 1–9, Enter, Esc or Ctrl-C (exit 130). It preselects the account last used in the directory, then the most recent one.

## 10. tmux (`tmux/`, `commands/tmux.ts`)

- Sessions are named `xclaude-<account>_<label>` (`xclaude--<label>` for `--empty`); `_` can't appear in account names, so names never collide. They're **found by `@xclaude=1`**, never by name, and targeted by session id. tmux itself is the only record. `rename` moves an account's sessions: `@xclaude_account`, the session name and the `[account]` the status bar starts with; a command already typed in their shells keeps the old name.
- The command is typed into the session's shell with `send-keys -l`, then `Enter`, so quitting Claude leaves a shell and up-arrow reruns it.
- tmux runs without the account variables and without Claude Code's per-session variables (`CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION`, the messaging socket, …). A server started from inside a Claude session must not mark its shells as nested sessions.
- A trailing `;` in an argument is escaped as `\;` (tmux would read a command separator). Format output uses `|` separators with the free-text directory last, since tmux escapes control characters.
- The `CLAUDE` column comes from `claude agents --json` (one call; per account behind a switch). Each live pid is mapped to its session by walking parent pids up to a pane pid (`/proc` on Linux, one `ps` call on macOS), and the most urgent state wins: needs input > working > idle.

## 11. Shell integration (`shell/`)

- `shell install` targets `~/.zshrc` (under `$ZDOTDIR` when set) and `~/.bashrc`, whichever exist, or the ones asked for with `--zsh`/`--bash`; on macOS also `~/.bash_profile` when it exists and doesn't source `~/.bashrc`.
- The rc block only sources `~/.xclaude/shell/init.<shell>`, so the rc file is edited once. Symlinked rc files are edited at their target; read-only ones get the block printed for a manual install.
- The init files are regenerated on `shell install`, on `guard on|off`, and on the first run after an update. Each starts with `command -v xclaude || return 0`, so a leftover block is harmless.
- **Completion** is a thin shim that calls `xclaude __complete <shell> <cword> <words…>`, which answers with a directive (`default`, `files`, `dirs`, `nospace`) and candidates. That's about 25 ms, and `--help` parsing is cached. bash's `COMP_WORDBREAKS` split of `--flag=value` is joined back in Node, which answers with only the part readline replaces. The bash shim targets bash 3.2 (no `compopt`, `mapfile` or associative arrays) and is tested in the `bash:3.2` image. zsh registers from a one-shot `precmd` hook, so a later `compinit` can't wipe the `compdef`, and it's tested interactively in tmux.
- **Guard:** a `claude()` function that passes through when `XCLAUDE_ACCOUNT` or `CLAUDE_CODE_CHILD_SESSION` is set, or when xclaude isn't installed.

## 12. Update check (`update.ts`)

Every command that runs after the config loads (so not `help`, `-v`, `doctor` or the hidden ones) does this when stderr is a terminal:

- When `cache/update-check.json` names a version newer than the running one, it prints `xclaude: an update is available (0.1.2 → 0.1.3); please run npm install -g xclaude-cli to update`. It's only a note: nothing waits or asks.
- When the last check is a day old (or missing, or in the future), it starts `xclaude __update-check` in the background and goes on (about 2 ms). The process starts through `sh -c '… &'` in a new session, so it's orphaned at once: claude never inherits it through execve, and closing the terminal doesn't stop it. It fetches `https://registry.npmjs.org/xclaude-cli/latest` (10 s timeout) and records `{ checkedAt, latest }`. A new release therefore shows from the open after the check that found it.
- A failed check (offline, the registry down, a bad answer) is silent and records nothing, so the next open tries again.

## 13. Known limitations

- `.claude.json` and `settings.json` are per account: MCP servers, folder trust, plugins and the statusline are set per account, and `settings.json` takes what `~/.claude/settings.json` sets (§8). `~/.claude.json`'s MCP servers reach an account's sessions through `--mcp-config` (§8), so `xclaude <name> mcp list` doesn't show them. A session still running in an account could save its settings from a copy it read before a merge and drop what the merge brought; the base then counts that as the account's deletion. `doctor` shows it, and `set <name> --inherit reset` brings it back. A plugin installed under another login shows in an account's `/plugin`, on or off as §8 says, but uninstalling it removes it for every login, since the registry is shared. The `~/.claude` login gets no such listing: a plugin an account installed is missing from its Installed tab until `claude plugin enable <plugin>` (Discover offers it too, but installing there downloads it again).
- Since 2.1.280 Claude Code asks a person, even in auto mode, before a Write or Edit that reaches `~/.claude` through an account's link (F30). Memory doesn't go through the links (§9), but plan mode in an account asks before it saves the plan file (plans go to `<config dir>/plans`, and `plansDirectory` only takes a folder inside the project), and so does an edit to a personal skill, agent or command made through the account's path, where plain claude lets auto mode decide. Subagents with `memory: local` keep that memory in `~/.claude/projects/<project>/agent-memory-local/` in accounts (F31), not in the project's `.claude/agent-memory-local/`.
- Opening the same conversation in two terminals at once can corrupt it, and Claude Code shows no warning when the other terminal runs another account. Two accounts using `--chrome` at once may fight over the native-messaging manifest (untested).
- A machine with `forceLoginOrgUUID` refuses other orgs' logins (`doctor` reports it). An org's server-managed `cleanupPeriodDays` sweeps everyone's shared transcripts when that account runs (`doctor` warns below 30 days), and so does an account's own value (F27), which is why the merge (§8) brings `~/.claude`'s.
- `history.jsonl` isn't pruned while it's only reached through links (Claude Code skips symlinked history when pruning).
- Launching from `$HOME` makes `~/.claude/settings.json` that session's project settings. Under `$HOME`, the ancestor walk also finds `~/.claude/CLAUDE.md` and `rules/`, but Claude Code loads each file once.
- Plugins and tool results record paths inside the account dir that wrote them (F23). Plugins don't depend on them, but saved tool outputs do, so `rm` keeps the account's links. Once that leftover is deleted, the account's old conversations can't reopen their saved long outputs (the start still shows in the conversation, and the files stay in `~/.claude`).
- The store and `~/.xclaude` must be on one filesystem for merges (hard links); `doctor` warns otherwise.
- Renaming an account on macOS means logging in again (§2). Hooks and statuslines see the new `XCLAUDE_ACCOUNT`, and an editor or script that sets `CLAUDE_CONFIG_DIR` by hand needs the new folder. Something started from a session that outlives it, a dev server say, still names the folder in its environment and holds up `rename` until it ends.
- **Residual races, accepted:**
  - A history writer that resolved the old path, waited out the account's lock and appended without the store's lock could, in a roughly one-second window, collide with another account's history merge.
  - A launch of an account that starts while `rename` moves it, after its check for running processes, runs under the old name's folder.
  - Two processes taking over the same stale lock at the same moment can both proceed (proper-lockfile has the same race). A holder that notices it lost the lock stops without undoing anything, and merges never read through links or overwrite, so directory merges lose nothing; a history rewrite racing another process's rewrite could drop the lines appended in between.

## 14. Facts the design relies on

"Observed" means seen in the Claude Code binary (v2.1.282), "Doc" Claude Code's documentation, "Issue" an issue in anthropics/claude-code, and "tested" checked by xclaude's tests or spike runs. The ones xclaude depends on were re-checked with 2.1.283 on Linux and macOS.

| # | Fact | Confidence |
|---|---|---|
| F1 | `CLAUDE_CONFIG_DIR` relocates the whole config dir, `.claude.json` and the `/login` credential included (`.credentials.json` on Linux; on macOS a Keychain entry keyed to the dir). | Doc |
| F2 | One config dir per account is the documented way to run several accounts (anthropics/claude-code #20131, #24963). | Issue |
| F3 | The background supervisor runs per config dir, with state in `jobs/` and `daemon/`. | Doc |
| F4 | `claude agents --json` lists live sessions (and working or blocked background ones) with `cwd`, `kind`, `pid`, `status`, `waitingFor`…, but no account. | Doc |
| F5 | `--resume <id>` also searches other projects (v2.1.223+); `--continue` is limited to the current directory. | Doc |
| F6 | Auto memory lives in `projects/<project>/memory/`. | Doc |
| F7 | `@imports` in the user-level `CLAUDE.md` load without an approval prompt. | Doc |
| F8 | `--model`/`--effort` apply to one session; `--effort` takes six values; `CLAUDE_CODE_EFFORT_LEVEL` beats the saved level, and `--effort` beats it (current docs). | Doc |
| F9 | `cleanupPeriodDays` (default 30) sweeps transcripts and more; server-managed settings can set it. | Doc |
| F10 | Atomic writes replace a symlinked file with a regular one; links to individual folders inside `projects/` broke several features. | Issue |
| F11 | Synced skills live in `skills/synced/`, removed ones in `skills/.trash`. | Doc / Issue |
| F12 | `~/.claude/CLAUDE.md` and `rules/` also load through the ancestor walk from under `$HOME`; `settings.json` only from `$HOME` itself. | Issue / Observed |
| F13 | Prompt history is appended under a proper-lockfile lock on the file's resolved path (stale 10 s); pruning skips a symlinked `history.jsonl`. | Observed |
| F14 | Claude Code knows 64 state entries of its own (Appendix A below; 2.1.301 added `remote-control`, 2.1.333 `config.json`); a storage backend sits behind a startup gate (not active in 2.1.283). | Observed |
| F15 | Chrome integration uses one native-messaging manifest per browser, rewritten by a session with a different config dir. | Doc |
| F16 | `claude auth status` prints JSON (`email`, `orgId`, `orgName`) and exits 0/1; `claude daemon stop --any` stops the supervisor. | Doc |
| F17 | Hooks and the statusline get no account field but inherit the environment (`XCLAUDE_ACCOUNT`). | Doc |
| F18 | The VS Code extension runs its own CLI; its `environmentVariables` setting can set `CLAUDE_CONFIG_DIR`. | Doc |
| F19 | The native install is `~/.local/bin/claude` → `~/.local/share/claude/versions/<v>`; npm, Homebrew and apt/dnf/apk also exist. | Doc |
| F20 | `process.execve` exists since Node 22.15 (experimental); argv[0] must be passed; before Node 26.1 a failed call aborts the process. | Doc / tested |
| F21 | The macOS Keychain entry is keyed to the literal `CLAUDE_CONFIG_DIR` string: its service is `Claude Code-credentials-` and the first 8 hex digits of the string's SHA-256, read and written with the `security` tool. `CLAUDE_SECURESTORAGE_CONFIG_DIR` overrides it, and moves the plaintext `.credentials.json` with it. | Observed; the details in 2.1.323 |
| F22 | `CLAUDE_CODE_CHILD_SESSION=1` (and `CLAUDECODE=1`) are set in the processes Claude Code spawns. | Doc / Observed |
| F23 | Shared data records paths under the writing account's dir (plugin registry, tool results). Spike 13 found that plugins resolve under the reading account's own dir, while saved tool outputs are opened through the recorded path. | Observed / tested |
| F24 | With `CLAUDE_CONFIG_DIR` set, Claude Code also scans `~/.claude/ide`. | Observed |
| F25 | `/plugin`'s Installed tab lists only the plugins named in the config dir's `enabledPlugins` (on or off), while `claude plugin list` lists every record in `installed_plugins.json`. `claude plugin enable <id>` adds the id to the user settings without touching the registry. | Observed in 2.1.296 / tested by hand |
| F26 | Settings sources apply in the order user (`<config dir>/settings.json`), project, local, `--settings`, managed, later ones winning for single values; permission rules, hooks and `autoMode` lists are combined. `autoMode` and `defaultMode: "auto"` are read only from user, `--settings` and managed settings. | Observed in 2.1.301 |
| F27 | The daily retention sweep lists `<config dir>/projects` (and `file-history`, `session-env`, `tasks`, `uploads`) through a top-level link, and deletes what is older than that session's `cleanupPeriodDays` (30 when unset). | Observed in 2.1.301 |
| F28 | `--mcp-config` loads MCP servers from files in addition to the configured ones, repeatable; `--strict-mcp-config` uses only those. | Doc |
| F29 | Credentials in the environment come before the `/login` saved in the config dir, whatever `CLAUDE_CONFIG_DIR` says: a cloud-provider switch, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` (once approved, in an interactive session), `apiKeyHelper`, `CLAUDE_CODE_OAUTH_TOKEN`, a named `ANTHROPIC_PROFILE`; a settings file's `env` block counts as environment. With `CLAUDE_CODE_OAUTH_TOKEN` set, a 401 doesn't fall back to the saved login. `claude auth status` names the credential in use in `authMethod` (`claude.ai` for the saved login). | Doc / Observed in 2.1.303 |
| F30 | Since 2.1.280 a Write or Edit is judged both by the path it names and by where that path leads through links. The folders Claude Code writes without asking (auto memory, plan files, subagent memory) are recognized by their path under the config dir, so a write that reaches `~/.claude` through an account's link isn't recognized. Only where it lands is inside `~/.claude`, a sensitive location, so it becomes a question only a person can answer: auto mode doesn't ask its classifier, and allow rules, `additionalDirectories` and a PreToolUse hook's allow don't change that. Plain claude's writes name `~/.claude` directly. | Observed in 2.1.308, and with a real account in 2.1.311 (changelog 2.1.280) |
| F31 | `CLAUDE_CODE_REMOTE_MEMORY_DIR` (undocumented) takes the config dir's place as the base of auto memory, `<dir>/projects/<project>/memory/` under the same project key, and of `memory: user` subagent memory, `<dir>/agent-memory/`. It also moves `memory: local` subagent memory to `<dir>/projects/<project>/agent-memory-local/`. Project settings can't set it, and the teammates Claude Code starts inherit it. | Observed in 2.1.308; auto memory with a real account in 2.1.311 |

**Sources:** Claude Code's docs at code.claude.com/docs/en/ (authentication, claude-directory, agent-view, sessions, memory, sub-agents, model-config, settings-reference, env-vars, data-usage, chrome, hooks, statusline, cli-reference, setup, troubleshoot-install, managed-settings, vs-code), its CHANGELOG, Node's `process` docs, and anthropics/claude-code issues #20131, #24963, #30230, #47056, #55456, #31649, #40857, #88307, #15786, #3575, #51488, #96690, #96511, #97062, #96321, #14836, #95373, #88405, #90523, #22166 and #29051.

## 15. Claude Code's own state entries (Appendix A)

Kept per account unless the share table lists them (`APPENDIX_A` in `link/table.ts`; `scripts/claude-state-entries.ts` diffs it against a new binary):

`.claude.json`, `.claude.json.backup`, `.credentials.json`, `projects`, `sessions`, `todos`, `shell-snapshots`, `statsig`, `file-history`, `history.jsonl`, `ide`, `logs`, `backups`, `.session_ingress_token`, `policy-limits.json`, `remote-settings.json`, `hfi-auth.json`, `config.json`, `daemon`, `jobs`, `teams`, `usage-data`, `shares`, `state`, `uploads`, `feedback`, `feedback-bundles`, `plans`, `telemetry`, `dump-prompts`, `debug`, `traces`, `startup-perf`, `cache`, `mcp-discovery-cache`, `mcp-needs-auth-cache.json`, `gh-pr-status-cache.json`, `tasks`, `local`, `antproto.json`, `ccr`, `session-env`, `bridge-spawn`, `active-time.json`, `loop.md`, `server-sessions.json`, `image-cache`, `paste-cache`, `file-transfers`, `mcp-skill-archives`, `stats-cache.json`, `computer-use.lock`, `server.lock`, `api-dumps`, `chrome`, `downloads`, `local-settings`, `project-settings`, `remote`, `remote-control`, `scratch`, `seed-admin`, `storage-v2`, `systemd`; plus `daemon.log*` and `policy-limits.json.stamp.json`.
