// xclaude rename <name> <new-name> [-y]
import fs from "node:fs";
import path from "node:path";
import { authStatus, runClaude } from "../claude/auth.ts";
import { findClaude } from "../claude/resolve.ts";
import { describeProcs, namesDir, type Proc, processesUsing } from "../claude/running.ts";
import { accountNameProblem, type Config, loadConfig, MAIN, renameAccount, saveConfig } from "../core/config.ts";
import { Cancelled, EXIT_OK, UsageError, XError } from "../core/errors.ts";
import { lstatOrNull, moveNoClobber, readFileOrNull, removeTree } from "../core/fsutil.ts";
import { parseOptions } from "../core/options.ts";
import { accountDir, tildify } from "../core/paths.ts";
import { confirm } from "../core/prompt.ts";
import { renameInState, updateState } from "../core/state.ts";
import type { Ctx } from "../ctx.ts";
import { unknownAccount } from "../grammar.ts";
import { CREDENTIAL_VARS, identityEnv } from "../launch/env.ts";
import { basePath, forgetInherit } from "../link/inherit.ts";
import { leaveLinks, strayFolders } from "../link/leftover.ts";
import { forgetMcp } from "../link/mcp.ts";
import { normalizePaths } from "../link/normalize.ts";
import { unmanageable } from "../link/repair.ts";
import { shareTable } from "../link/table.ts";

const USAGE = "usage: xclaude rename <name> <new-name> [-y]";

/** What rename takes from the machine; tests replace it. */
export interface RenameDeps {
  /** Decides where the login lives: on macOS a Keychain entry keyed to the folder's path (F21). */
  platform: NodeJS.Platform;
  /** The processes running under the given config dirs, or null when they can't be read. */
  processes: (dirs: string[]) => Proc[] | null;
  /** Moves the account's tmux sessions to the new name and returns their labels. */
  moveSessions: (from: string, to: string) => string[];
}

export async function renameCommand(ctx: Ctx, config: Config, args: string[], deps: Partial<RenameDeps> = {}): Promise<number> {
  const { platform = process.platform, processes = (dirs: string[]) => processesUsing(dirs), moveSessions = () => [] } = deps;
  const p = parseOptions(args, { yes: { short: "y" } }, "rename");
  const [from, to, ...extra] = p.positionals;
  if (!from || !to || extra.length) throw new UsageError(USAGE);
  const yes = Boolean(p.values.yes);
  if (from === MAIN) throw new UsageError("the main identity is the login in ~/.claude, and its name is fixed");
  if (!Object.hasOwn(config.accounts, from)) throw unknownAccount(from, config);
  if (to === from) throw new UsageError(`${from} is already called that`);
  const problem = accountNameProblem(to);
  if (problem) throw new UsageError(problem);
  if (Object.hasOwn(config.accounts, to)) throw new XError(`account "${to}" already exists; pick another name`);

  const log = (line: string) => ctx.io.err(`${line}\n`);
  const t = (where: string) => tildify(where, ctx.paths.home);
  const dir = accountDir(ctx.paths, from);
  const target = accountDir(ctx.paths, to);
  const st = lstatOrNull(dir);
  if (st) {
    const refusal = unmanageable(dir, ctx.paths.store) ?? (st.isDirectory() ? null : "isn't a folder");
    if (refusal) throw new XError(`not renaming ${from}: ${t(dir)} ${refusal}`);
  }
  // The new name's folder must be free, or a removed account's leftover, holding only links: the
  // account brings the same links, so paths recorded through the leftover keep working.
  const replace = lstatOrNull(target) !== null;
  if (replace) {
    const f = strayFolders(ctx.paths, config).find((x) => x.name === to);
    if (f?.kind !== "leftover") {
      const what = f?.kind === "content" ? ` and holds more than links (${f.entries.join(", ")})` : "";
      throw new XError(`not renaming ${from}: ${t(target)} already exists${what}; move it away, or pick another name`);
    }
  }

  // A session still running under the folder would keep its old path: it would write its login
  // and settings into the old name's folder, and a refreshed login there would leave the moved one
  // unusable.
  const mine = processes([dir]);
  // So would one of a removed account still running in the leftover the new name takes over.
  const theirs = replace ? processes([target]) : [];
  if (mine === null || theirs === null) {
    if (!yes) {
      throw new XError(`not renaming ${from}: couldn't check whether Claude Code still runs in it on this machine; quit its sessions, background ones too, then run this again with -y`);
    }
    log(`xclaude: couldn't check whether Claude Code still runs in ${from}; going on (-y)`);
  }
  const here = (dirs: string[]) => (ctx.env.CLAUDE_CONFIG_DIR && namesDir(ctx.env.CLAUDE_CONFIG_DIR, dirs) ? " (this terminal is one of them)" : "");
  if (mine?.length) {
    throw new XError(
      `not renaming ${from}: these still run as ${from}: ${describeProcs(mine)}${here([dir])}. Quit its Claude Code sessions, background ones too, and what they started, then run this again.`,
    );
  }
  if (theirs?.length) {
    throw new XError(`not renaming ${from}: these still run in ${t(target)}, the folder ${to} would take over: ${describeProcs(theirs)}${here([target])}. Quit them first.`);
  }

  // On macOS the login is a Keychain entry keyed to the folder's path (F21), so it can't follow the
  // folder. Like rm, the account is logged out first, so the entry doesn't linger for a later
  // account of the old name.
  let claude: string | null = null;
  let logOut = false;
  if (platform === "darwin" && st) {
    try {
      claude = findClaude(ctx.env, config, ctx.paths.home, ctx.selfPath);
    } catch (e) {
      if (!(e instanceof XError)) throw e;
    }
    // Only the saved login counts here, not a credential in the shell that comes before it (F29).
    const env = identityEnv(ctx, from);
    for (const name of CREDENTIAL_VARS) delete env[name];
    const status = claude ? await authStatus(claude, env) : null;
    logOut = status === null || status.loggedIn || status.error !== null;
    if (logOut && !yes) {
      if (!ctx.tty.stdin) throw new UsageError(`renaming ${from} on macOS logs it out: run it in a terminal, or pass -y`);
      const ok = confirm(`Rename ${from} to ${to}? On macOS the login is tied to the folder's path, so ${from} is logged out first, and ${to} logs in again.`);
      if (!ok) {
        log("xclaude: nothing renamed");
        throw new Cancelled();
      }
    }
  }

  const table = shareTable(config, ctx.switches);
  if (ctx.switches.normalizePaths && table.dirs.includes("plugins")) {
    normalizePaths(ctx.paths, { account: from, lockWaitMs: Infinity, log });
  }
  if (logOut) {
    const res = claude ? await runClaude(claude, ["auth", "logout"], identityEnv(ctx, from)) : null;
    if (res?.code !== 0) {
      const why = res ? (res.stderr || res.stdout).trim().split("\n")[0] : "claude wasn't found";
      log(`xclaude: logging ${from} out failed (${why}); its login may remain in the Keychain, under the old folder's path`);
    }
  }

  // The move: the folder, with its login on Linux, then the config. A failed config write puts the folder back.
  if (st) {
    try {
      if (replace) removeTree(target);
      fs.renameSync(dir, target);
    } catch (e) {
      throw new XError(`not renaming ${from}: moving ${t(dir)} to ${t(target)} failed: ${(e as Error).message}`);
    }
  }
  try {
    const fresh = loadConfig(ctx.paths, { create: false }).config;
    if (!Object.hasOwn(fresh.accounts, from) || Object.hasOwn(fresh.accounts, to)) {
      throw new XError(`not renaming ${from}: the config changed meanwhile; run this again`);
    }
    renameAccount(fresh, from, to);
    saveConfig(ctx.paths, fresh);
  } catch (e) {
    if (st) {
      try {
        fs.renameSync(target, dir);
      } catch {
        log(`xclaude: couldn't move ${t(target)} back to ${t(dir)}; move it by hand`);
      }
    }
    throw e;
  }

  // Everything else that goes by the name. The rename has happened, so a step that fails only says so.
  const step = (what: string, run: () => void) => {
    try {
      run();
    } catch (e) {
      log(`xclaude: ${what} failed: ${(e as Error).message}`);
    }
  };
  let kept = false;
  if (st) {
    step(`keeping links at ${t(dir)} for conversations from before`, () => {
      kept = leaveLinks(dir, target, table);
    });
    step(`removing ${t(dir)}.lock`, () => removeTree(`${dir}.lock`));
  }
  step(`moving what ${from} took from ~/.claude/settings.json`, () => {
    forgetInherit(ctx.paths, to);
    const base = basePath(ctx.paths, from);
    const baseStat = lstatOrNull(base);
    if (baseStat) moveNoClobber(base, basePath(ctx.paths, to), baseStat);
  });
  // Written again at the next launch, under the new name.
  step("removing the old --mcp-config file", () => {
    forgetMcp(ctx.paths, from);
    forgetMcp(ctx.paths, to);
  });
  step("updating state.json", () => updateState(ctx.paths, (s) => renameInState(s, from, to)));
  let sessions: string[] = [];
  step("moving its tmux sessions", () => {
    sessions = moveSessions(from, to);
  });

  log(`xclaude: renamed ${from} to ${to}; its config dir is now ${t(target)}, so use that wherever you set CLAUDE_CONFIG_DIR by hand (an editor's settings, say)`);
  if (kept) {
    log(`xclaude: ${t(dir)} keeps links into ~/.claude, so conversations from before can still open their saved long outputs; delete it with: xclaude rm ${from}`);
  }
  if (sessions.length) log(`xclaude: tmux sessions now on ${to}: ${sessions.join(", ")} (a command already typed in them still says ${from})`);
  const settings = readFileOrNull(path.join(target, "settings.json"));
  if (settings && mentions(settings, [dir, t(dir)])) log(`xclaude: ${to}'s settings.json still names ${t(dir)}; change that to ${t(target)}`);
  if (logOut) log(`xclaude: log ${to} in again with \`xclaude ${to} auth login\`, or /login inside \`xclaude ${to}\``);
  return EXIT_OK;
}

/** Whether text names one of the paths, as a whole name: "accounts/acme" doesn't count in "accounts/acme-2". */
function mentions(text: string, paths: string[]): boolean {
  const escaped = paths.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?:${escaped.join("|")})(?![A-Za-z0-9_-])`).test(text);
}
