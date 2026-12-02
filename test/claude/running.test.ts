// Finding the processes that run under an account's config dir.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { describeProcs, namesDir, parsePs, processesUsing } from "../../src/claude/running.ts";
import { waitFor } from "../helpers/tmux.ts";
import { removeTemp, tempDir } from "../helpers/tmp.ts";

let root: string;
let children: ChildProcess[];
beforeEach(() => {
  root = tempDir();
  children = [];
});
afterEach(() => {
  for (const c of children) c.kill("SIGKILL");
  removeTemp(root);
});

describe("namesDir", () => {
  it("matches the dir in any spelling of the same folder, and nothing else", () => {
    const dir = path.join(root, "accounts", "acme");
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(path.join(root, "accounts"), path.join(root, "via"));
    assert.ok(namesDir(dir, [dir]));
    assert.ok(namesDir(`${dir}/`, [dir]));
    assert.ok(namesDir(`${root}/accounts/../accounts/acme`, [dir]));
    assert.ok(namesDir(path.join(root, "via", "acme"), [dir]), "through a link");
    assert.ok(!namesDir(`${dir}-2`, [dir]));
    assert.ok(!namesDir("accounts/acme", [dir]), "a relative value");
    assert.ok(!namesDir("", [dir]));
  });
});

describe("parsePs", () => {
  const dir = "/Users/me/.xclaude/accounts/acme";
  const lines = (...l: string[]) => `${l.join("\n")}\n`;

  it("finds the processes whose environment names the dir, with their names", () => {
    const out = lines(
      "    1 /sbin/launchd",
      `  100 /usr/local/bin/node /usr/local/bin/xclaude rename acme work PATH=/usr/bin HOME=/Users/me`,
      `  200 /Users/me/.local/share/claude/versions/2.1.323 --resume PATH=/usr/bin CLAUDE_CONFIG_DIR=${dir} XCLAUDE_ACCOUNT=acme`,
      `  300 -zsh TERM=xterm CLAUDE_CONFIG_DIR=${dir}/`,
      `  400 /bin/zsh CLAUDE_CONFIG_DIR=${dir}-2 PATH=/usr/bin`,
      `  500 ps -axww -E CLAUDE_CONFIG_DIR=${dir}`,
    );
    assert.deepEqual(parsePs(out, [dir], [500], 100), [
      { pid: 200, name: "2.1.323" },
      { pid: 300, name: "-zsh" },
    ]);
  });

  it("keeps a value with spaces whole", () => {
    const spaced = "/Users/me/My Home/.xclaude/accounts/acme";
    const out = lines("  100 node PATH=/usr/bin", `  200 claude CLAUDE_CONFIG_DIR=${spaced} XCLAUDE_ACCOUNT=acme`, `  300 claude CLAUDE_CONFIG_DIR=${spaced}`);
    assert.deepEqual(
      parsePs(out, [spaced], [], 100)!.map((p) => p.pid),
      [200, 300],
    );
  });

  it("can't tell when its own line shows no environment", () => {
    assert.equal(parsePs(lines("  100 node", `  200 claude CLAUDE_CONFIG_DIR=${dir}`), [dir], [], 100), null);
    assert.equal(parsePs("", [dir], [], 100), null);
  });
});

describe("processesUsing", () => {
  const start = (env: Record<string, string>) => {
    const child = spawn("/bin/sleep", ["30"], { env: { PATH: "/usr/bin:/bin", ...env }, stdio: "ignore" });
    children.push(child);
    return child;
  };

  it("finds this machine's processes started with the config dir, and not others", { skip: !["linux", "darwin"].includes(process.platform) }, async () => {
    const dir = path.join(root, "accounts", "acme");
    fs.mkdirSync(dir, { recursive: true });
    const mine = start({ CLAUDE_CONFIG_DIR: dir });
    const other = start({ CLAUDE_CONFIG_DIR: `${dir}-2` });
    let found: number[] = [];
    await waitFor(() => {
      found = (processesUsing([dir]) ?? []).map((p) => p.pid);
      return found.includes(mine.pid!);
    }, "the process to show");
    assert.ok(!found.includes(other.pid!));
    assert.ok(!found.includes(process.pid));
    mine.kill("SIGKILL");
    await waitFor(() => !(processesUsing([dir]) ?? []).some((p) => p.pid === mine.pid), "the process to go");
  });

  it("can't tell on other platforms", () => {
    assert.equal(processesUsing(["/x"], "win32"), null);
  });
});

describe("describeProcs", () => {
  it("names the first five", () => {
    const procs = [1, 2, 3, 4, 5, 6, 7].map((pid) => ({ pid, name: "claude" }));
    assert.equal(describeProcs(procs.slice(0, 2)), "1 (claude), 2 (claude)");
    assert.equal(describeProcs(procs), "1 (claude), 2 (claude), 3 (claude), 4 (claude), 5 (claude), and 2 more");
  });
});
