// The processes running under a config dir, found by CLAUDE_CONFIG_DIR in their
// environment: Claude Code itself, its background sessions and supervisor, and
// whatever they started (shells, MCP servers), since they all inherit it. The
// environment is read from /proc on Linux and from `ps -E` on macOS; either way
// only the user's own processes can be read, which is all that matters here.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { realpathOrNull } from "../core/paths.ts";

export interface Proc {
  pid: number;
  /** The command's name, for messages. */
  name: string;
}

const VAR = "CLAUDE_CONFIG_DIR=";

/** Whether a CLAUDE_CONFIG_DIR value names one of the dirs, in this spelling, with a trailing slash, or through links. */
export function namesDir(value: string, dirs: readonly string[]): boolean {
  if (!path.isAbsolute(value)) return false;
  const plain = path.normalize(value).replace(/(.)\/+$/, "$1");
  if (dirs.includes(plain)) return true;
  const real = realpathOrNull(value);
  return real !== null && dirs.some((d) => realpathOrNull(d) === real);
}

/** One process's environment from /proc, or null when it can't be read (another user's, or gone). */
function procEnv(pid: string): string[] | null {
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
  } catch {
    return null;
  }
}

function fromProc(dirs: readonly string[], exclude: readonly number[]): Proc[] | null {
  let pids: string[];
  try {
    pids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
  } catch {
    return null;
  }
  // Without our own environment readable, nobody's is (/proc missing or locked down).
  if (procEnv("self") === null) return null;
  const out: Proc[] = [];
  for (const pid of pids) {
    if (exclude.includes(Number(pid))) continue;
    const value = procEnv(pid)?.find((v) => v.startsWith(VAR));
    if (value === undefined || !namesDir(value.slice(VAR.length), dirs)) continue;
    let name = "?";
    try {
      name = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim() || name;
    } catch {
      // gone meanwhile; still worth naming by pid
    }
    out.push({ pid: Number(pid), name });
  }
  return out;
}

/**
 * The matching processes in `ps -axww -E -o pid=,command=` output, where each
 * line is the pid, the command and its arguments, then the environment as
 * NAME=value words. Null when the line of `self` shows no environment: then
 * this `ps` can't show anyone's.
 */
export function parsePs(text: string, dirs: readonly string[], exclude: readonly number[], self: number): Proc[] | null {
  const out: Proc[] = [];
  let sawSelf = false;
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const rest = m[2]!;
    if (pid === self) sawSelf = / (?:PATH|HOME|USER)=/.test(rest);
    if (exclude.includes(pid) || pid === self) continue;
    // A value runs up to the next " NAME=" or the end of the line, so one with spaces stays whole.
    for (const v of rest.matchAll(/ CLAUDE_CONFIG_DIR=(.*?)(?= [A-Za-z_][A-Za-z0-9_]*=|$)/g)) {
      if (namesDir(v[1]!, dirs)) {
        out.push({ pid, name: path.basename(rest.split(" ")[0]!) || "?" });
        break;
      }
    }
  }
  return sawSelf ? out : null;
}

function fromPs(dirs: readonly string[], exclude: readonly number[]): Proc[] | null {
  const res = spawnSync("ps", ["-axww", "-E", "-o", "pid=,command="], { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  if (res.error || res.status !== 0) return null;
  // ps itself inherits this process's environment, which may name the dir.
  return parsePs(res.stdout, dirs, [...exclude, res.pid], process.pid);
}

/**
 * The processes, other than this one, whose environment sets CLAUDE_CONFIG_DIR
 * to one of the dirs. Null when this machine doesn't let us read them.
 */
export function processesUsing(dirs: readonly string[], platform: NodeJS.Platform = process.platform): Proc[] | null {
  const exclude = [process.pid];
  if (platform === "linux") return fromProc(dirs, exclude);
  if (platform === "darwin") return fromPs(dirs, exclude);
  return null;
}

/** "1234 (claude), 5678 (zsh)", the first five, then "and 3 more". */
export function describeProcs(procs: readonly Proc[]): string {
  const shown = procs.slice(0, 5).map((p) => `${p.pid} (${p.name})`);
  if (procs.length > 5) shown.push(`and ${procs.length - 5} more`);
  return shown.join(", ");
}
