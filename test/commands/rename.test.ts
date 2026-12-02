// rename, in process: the macOS login, and what the process check decides.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Proc } from "../../src/claude/running.ts";
import { type RenameDeps, renameCommand } from "../../src/commands/rename.ts";
import { loadConfig } from "../../src/core/config.ts";
import { XError } from "../../src/core/errors.ts";
import { accountDir } from "../../src/core/paths.ts";
import { repairAccount } from "../../src/link/repair.ts";
import { shareTable } from "../../src/link/table.ts";
import { type TestCtx, testCtx } from "../helpers/ctx.ts";
import { type FakeCall, fakeLogin } from "../helpers/sandbox.ts";

let ctx: TestCtx;
beforeEach(() => {
  ctx = testCtx();
  const config = ctx.setConfig((c) => {
    c.accounts.acme = { model: "opus", effort: null, args: [] };
  });
  repairAccount({ paths: ctx.paths, account: "acme", table: shareTable(config, ctx.switches), lockWaitMs: Infinity, replaceWrongLinks: false, log: () => {} });
  fakeLogin(accountDir(ctx.paths, "acme"), { email: "a@acme.com", orgId: "org-1" });
});
afterEach(() => ctx.cleanup());

const config = () => loadConfig(ctx.paths, { create: false }).config;
const dir = (name: string) => accountDir(ctx.paths, name);
const calls = (): FakeCall[] => {
  const log = ctx.env.FAKE_CLAUDE_LOG!;
  return fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as FakeCall) : [];
};
const none = (): Proc[] => [];
const rename = (args: string[], deps: Partial<RenameDeps> = {}) => renameCommand(ctx, config(), args, { platform: "linux", processes: none, ...deps });
const rejects = async (args: string[], deps: Partial<RenameDeps>, message: RegExp) => {
  await assert.rejects(rename(args, deps), (e: unknown) => e instanceof XError && message.test(e.message));
  assert.ok(config().accounts.acme, "acme stays");
  assert.ok(fs.existsSync(path.join(dir("acme"), ".credentials.json")), "with its folder and login");
};

describe("rename on macOS", () => {
  const mac = { platform: "darwin" as const };

  it("asks first, since the account is logged out: without a terminal it needs -y", async () => {
    await rejects(["acme", "work"], mac, /renaming acme on macOS logs it out: run it in a terminal, or pass -y/);
    assert.ok(!calls().some((c) => c.argv.join(" ") === "auth logout"));
  });

  it("logs the account out under its old folder, then moves it", async () => {
    assert.equal(await rename(["acme", "work", "-y"], mac), 0);
    const logout = calls().find((c) => c.argv.join(" ") === "auth logout");
    assert.equal(logout?.env.CLAUDE_CONFIG_DIR, dir("acme"), "the Keychain entry of the old path goes");
    assert.equal(fs.existsSync(path.join(dir("work"), ".credentials.json")), false);
    assert.deepEqual(config().accounts.work, { model: "opus", effort: null, args: [] });
    assert.match(ctx.io.stderr, /log work in again with `xclaude work auth login`, or \/login inside `xclaude work`/);
  });

  it("asks nothing and logs nothing out when the account isn't logged in", async () => {
    fs.rmSync(path.join(dir("acme"), ".credentials.json"));
    assert.equal(await rename(["acme", "work"], mac), 0);
    assert.ok(!calls().some((c) => c.argv.join(" ") === "auth logout"));
    assert.doesNotMatch(ctx.io.stderr, /log work in again/);
  });

  it("judges the saved login alone, not a credential in the shell", async () => {
    fs.rmSync(path.join(dir("acme"), ".credentials.json"));
    ctx.env = { ...ctx.env, ANTHROPIC_API_KEY: "sk-ant-api03-shell" };
    assert.equal(await rename(["acme", "work"], mac), 0);
    assert.ok(!calls().some((c) => c.argv.join(" ") === "auth logout"));
  });
});

describe("rename on Linux", () => {
  it("moves the login with the folder, without calling claude", async () => {
    assert.equal(await rename(["acme", "work"]), 0);
    assert.ok(fs.existsSync(path.join(dir("work"), ".credentials.json")));
    assert.deepEqual(calls(), []);
  });
});

describe("rename and running processes", () => {
  it("refuses while something runs under the folder, and says so when it's this terminal", async () => {
    const busy = () => [
      { pid: 41, name: "claude" },
      { pid: 42, name: "zsh" },
    ];
    await rejects(["acme", "work"], { processes: busy }, /not renaming acme: these still run as acme: 41 \(claude\), 42 \(zsh\)\. Quit its Claude Code sessions/);
    ctx.env = { ...ctx.env, CLAUDE_CONFIG_DIR: `${dir("acme")}/` };
    await rejects(["acme", "work"], { processes: busy }, /42 \(zsh\) \(this terminal is one of them\)/);
  });

  it("checks the folder it takes over too", async () => {
    fs.mkdirSync(dir("work"));
    fs.symlinkSync(path.join(ctx.paths.store, "projects"), path.join(dir("work"), "projects"));
    const busy = (dirs: string[]) => (dirs.includes(dir("work")) ? [{ pid: 7, name: "claude" }] : []);
    await rejects(["acme", "work"], { processes: busy }, /these still run in ~\/\.xclaude\/accounts\/work, the folder work would take over: 7 \(claude\)/);
  });

  it("goes on only with -y when they can't be checked", async () => {
    await rejects(["acme", "work"], { processes: () => null }, /couldn't check whether Claude Code still runs in it.*run this again with -y/);
    assert.equal(await rename(["acme", "work", "-y"], { processes: () => null }), 0);
    assert.match(ctx.io.stderr, /couldn't check whether Claude Code still runs in acme; going on \(-y\)/);
  });
});

describe("rename and tmux", () => {
  it("moves the sessions after the account and names them", async () => {
    const moved: string[][] = [];
    const moveSessions = (from: string, to: string) => {
      moved.push([from, to]);
      return ["api", "web"];
    };
    assert.equal(await rename(["acme", "work"], { moveSessions }), 0);
    assert.deepEqual(moved, [["acme", "work"]]);
    assert.match(ctx.io.stderr, /tmux sessions now on work: api, web \(a command already typed in them still says acme\)/);
  });
});
