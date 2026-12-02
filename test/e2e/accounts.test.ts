// add, set, ls, rm and rename, end to end with the fake claude.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fakeLogin, makeSandbox, type Sandbox } from "../helpers/sandbox.ts";
import { capture, needTmux, startPane, tmux, waitFor } from "../helpers/tmux.ts";

let sb: Sandbox;
beforeEach(() => {
  sb = makeSandbox();
});
afterEach(() => sb.cleanup());

const config = () => JSON.parse(fs.readFileSync(path.join(sb.xhome, "config.json"), "utf8"));
const accDir = (name: string) => path.join(sb.xhome, "accounts", name);
const login = (email: string, orgId = "org-1", orgName = "Org One") => JSON.stringify({ email, orgId, orgName });

describe("add", () => {
  it("creates the account with its options, links it, runs claude, then checks the login", () => {
    const res = sb.run(["add", "acme", "--model", "opus", "--effort=max", "--args", "--add-dir ~/work '--append-system-prompt' 'be brief'"], {
      env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") },
    });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(config().accounts.acme, { model: "opus", effort: "max", args: ["--add-dir", path.join(sb.home, "work"), "--append-system-prompt", "be brief"] });
    assert.equal(fs.statSync(accDir("acme")).mode & 0o777, 0o700);
    assert.equal(fs.readlinkSync(path.join(accDir("acme"), "projects")), path.join(sb.store, "projects"));
    const calls = sb.fakeCalls();
    assert.deepEqual(calls[0]!.argv, [], "claude starts with no arguments for onboarding and /login");
    assert.equal(calls[0]!.env.CLAUDE_CONFIG_DIR, accDir("acme"));
    assert.deepEqual(calls[1]!.argv, ["auth", "status"]);
    assert.match(res.stderr, /acme is logged in as a@acme\.com \(Org One\)\. Launch it with: xclaude acme/);
  });

  it("lists the plugins already installed, turned off, before claude first starts", () => {
    fs.mkdirSync(path.join(sb.store, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(sb.store, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "foo@m": [{ scope: "user", installPath: "/x" }] } }));
    const res = sb.run(["add", "acme"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accDir("acme"), "settings.json"), "utf8")), { enabledPlugins: { "foo@m": false } });
    assert.ok(res.stderr.indexOf("foo@m is installed under another login") < res.stderr.indexOf("Starting Claude Code in it"));
  });

  it("turns on the installed plugins ~/.claude has on", () => {
    fs.mkdirSync(path.join(sb.store, "plugins"), { recursive: true });
    const record = [{ scope: "user", installPath: "/x" }];
    fs.writeFileSync(path.join(sb.store, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "foo@m": record, "bar@m": record } }));
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ enabledPlugins: { "foo@m": true } }));
    const res = sb.run(["add", "acme", "--inherit", "on"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accDir("acme"), "settings.json"), "utf8")).enabledPlugins, { "bar@m": false, "foo@m": true });
    assert.match(res.stderr, /acme turned on what ~\/\.claude has on: foo@m/);
    sb.run(["set", "acme", "--inherit", "off"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accDir("acme"), "settings.json"), "utf8")).enabledPlugins, { "bar@m": false, "foo@m": false });
  });

  it("merges ~/.claude/settings.json into the new account before claude first starts", () => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(git push *)"] }, env: { A: "1" } }));
    const res = sb.run(["add", "acme", "--inherit", "on"]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(config().accounts.acme.inherit, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accDir("acme"), "settings.json"), "utf8")), { permissions: { deny: ["Bash(git push *)"] } });
    assert.ok(res.stderr.indexOf("acme takes ~/.claude/settings.json now (permissions)") < res.stderr.indexOf("Starting Claude Code in it"));
  });

  it("takes nothing from ~/.claude with --inherit off", () => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(git push *)"] } }));
    const res = sb.run(["add", "acme", "--inherit", "off"]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(config().accounts.acme.inherit, false);
    assert.ok(!fs.existsSync(path.join(accDir("acme"), "settings.json")));
    assert.doesNotMatch(res.stderr, /until you choose/);
  });

  it("without a terminal, leaves the choice open, takes nothing and says once how to choose", () => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { deny: ["Bash(git push *)"] } }));
    const note = /acme doesn't take ~\/\.claude's settings, plugins and MCP servers until you choose: launch it in a terminal, or run xclaude set acme --inherit on \(or off\)/;
    let res = sb.run(["add", "acme"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, note);
    assert.equal(config().accounts.acme.inherit, undefined);
    assert.ok(!fs.existsSync(path.join(accDir("acme"), "settings.json")), "nothing taken");
    res = sb.run(["acme", "-p", "hi"]);
    assert.doesNotMatch(res.stderr, note, "said once");
    assert.ok(!fs.existsSync(path.join(accDir("acme"), "settings.json")));
    assert.match(sb.run(["set", "acme"]).stdout, /inherit not chosen yet/);
  });

  it("explains how to log in later", () => {
    const res = sb.run(["add", "acme"]);
    assert.equal(res.status, 0);
    assert.match(res.stderr, /acme isn't logged in yet\. Log in later with `xclaude acme auth login`, or \/login inside `xclaude acme`/);
    assert.ok(config().accounts.acme);
  });

  it("warns when the login duplicates another identity's", () => {
    sb.run(["add", "acme"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    const res = sb.run(["add", "again"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    assert.match(res.stderr, /warning: again and acme use the same login \(a@acme\.com \(Org One\)\)/);
    const other = sb.run(["add", "third"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com", "org-2", "Org Two") } });
    assert.doesNotMatch(other.stderr, /warning/, "same email in another org is fine");
  });

  it("says when the account signs in with a credential from the shell, without calling it a shared login", () => {
    const shell = { ANTHROPIC_API_KEY: "sk-ant-api03-shell" };
    sb.run(["add", "acme"], { env: shell });
    const res = sb.run(["add", "again"], { env: shell });
    assert.match(res.stderr, /xclaude: again signs in with an API key, not a claude\.ai login\. Launch it with: xclaude again/);
    assert.doesNotMatch(res.stderr, /use the same login/);
  });

  it("validates before creating anything", () => {
    for (const [args, re] of [
      [["add"], /usage: xclaude add <name>/],
      [["add", "main"], /reserved for the main identity/],
      [["add", "tmux"], /reserved: it's an xclaude command/],
      [["add", "Bad"], /isn't a valid account name/],
      [["add", "acme", "--effort", "extreme"], /--effort must be one of/],
      [["add", "acme", "--args", "'open"], /unterminated '/],
      [["add", "acme", "--bogus"], /add: unknown option --bogus/],
      [["add", "acme", "--inherit", "maybe"], /--inherit takes on or off, not "maybe"/],
    ] as const) {
      const res = sb.run([...args]);
      assert.equal(res.status, 2, args.join(" "));
      assert.match(res.stderr, re);
    }
    assert.equal(fs.existsSync(path.join(sb.xhome, "accounts")), false);
    sb.run(["add", "acme"]);
    const dup = sb.run(["add", "acme"]);
    assert.equal(dup.status, 1);
    assert.match(dup.stderr, /account "acme" already exists/);
  });
});

describe("set", () => {
  beforeEach(() => {
    sb.run(["add", "acme"]);
  });

  it("prints and edits the defaults", () => {
    let res = sb.run(["set", "acme"]);
    assert.equal(res.stdout, "acme\n  model   –\n  effort  –\n  args    –\n  inherit not chosen yet\n");
    res = sb.run(["set", "acme", "--model", "opus", "--effort", "xhigh", "--args", "--chrome --add-dir '/a b'"]);
    assert.equal(res.stdout, "acme\n  model   opus\n  effort  xhigh\n  args    --chrome --add-dir '/a b'\n  inherit not chosen yet\n");
    assert.deepEqual(config().accounts.acme, { model: "opus", effort: "xhigh", args: ["--chrome", "--add-dir", "/a b"] });
    sb.run(["set", "acme", "--unset", "model", "--unset=args"]);
    assert.deepEqual(config().accounts.acme, { model: null, effort: "xhigh", args: [] });
  });

  it("turns taking ~/.claude/settings.json off, on and back from scratch", () => {
    const settings = path.join(accDir("acme"), "settings.json");
    const read = () => JSON.parse(fs.readFileSync(settings, "utf8"));
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { allow: ["Read"] }, theme: "dark" }));
    sb.run(["acme", "-p", "hi"]);
    assert.ok(!fs.existsSync(settings), "nothing until it's chosen");
    let res = sb.run(["set", "acme", "--inherit", "on"]);
    assert.equal(config().accounts.acme.inherit, true);
    assert.deepEqual(read(), { permissions: { allow: ["Read"] }, theme: "dark" });
    fs.writeFileSync(settings, JSON.stringify({ ...read(), theme: "light" }));

    res = sb.run(["set", "acme", "--inherit", "off"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /inherit off/);
    assert.equal(config().accounts.acme.inherit, false);
    assert.deepEqual(read(), { theme: "light" }, "what acme changed stays");
    assert.match(res.stderr, /took back what acme had from ~\/\.claude\/settings\.json: permissions/);
    sb.run(["acme", "-p", "hi"]);
    assert.deepEqual(read(), { theme: "light" }, "a launch no longer merges");

    res = sb.run(["set", "acme", "--inherit=on"]);
    assert.equal(config().accounts.acme.inherit, true);
    assert.deepEqual(read(), { theme: "light", permissions: { allow: ["Read"] } });
    fs.writeFileSync(settings, JSON.stringify({ theme: "light" }));
    sb.run(["acme", "-p", "hi"]);
    assert.deepEqual(read(), { theme: "light" }, "a deletion in the account stays");
    sb.run(["set", "acme", "--inherit", "reset"]);
    assert.deepEqual(read(), { theme: "light", permissions: { allow: ["Read"] } });

    assert.match(sb.run(["set", "acme", "--inherit", "maybe"]).stderr, /--inherit takes on, off or reset/);
    sb.run(["set", "main", "--enable"]);
    assert.match(sb.run(["set", "main", "--inherit", "off"]).stderr, /--inherit is for accounts/);
  });

  it("turns the main identity on and off", () => {
    let res = sb.run(["set", "main", "--enable"]);
    assert.match(res.stdout, /^main \(enabled: the login in ~\/\.claude\)/);
    assert.equal(config().main.enabled, true);
    assert.equal(sb.run(["main", "-p", "x"]).status, 0);
    assert.equal(sb.fakeCalls().at(-1)!.env.CLAUDE_CONFIG_DIR, undefined);
    res = sb.run(["set", "main", "--disable", "--model", "haiku"]);
    assert.equal(config().main.enabled, false);
    assert.equal(config().main.model, "haiku");
    assert.match(sb.run(["main"]).stderr, /the main identity is disabled; enable it with: xclaude set main --enable/);
  });

  it("rejects bad requests", () => {
    for (const [args, re] of [
      [["set", "acme", "--enable"], /--enable and --disable are for the main identity/],
      [["set", "main", "--enable", "--disable"], /choose --enable or --disable/],
      [["set", "acme", "--unset", "color"], /--unset takes model, effort or args/],
      [["set", "acme", "--model", "x", "--unset", "model"], /contradict/],
      [["set", "acme", "--effort", "huge"], /--effort must be one of/],
      [["set", "nobody"], /unknown account or command "nobody"/],
      [["set"], /usage: xclaude set/],
    ] as const) {
      const res = sb.run([...args]);
      assert.equal(res.status, 2, args.join(" "));
      assert.match(res.stderr, re);
    }
  });
});

describe("ls", () => {
  it("shows logins, defaults and the exact config dir", () => {
    assert.equal(sb.run(["ls"]).stdout, "No accounts yet. Add one with: xclaude add <name>\n");
    sb.run(["add", "acme", "--model", "opus", "--args", "--chrome"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    sb.run(["add", "personal"]);
    sb.run(["set", "main", "--enable"]);
    const out = sb.run(["ls"]).stdout.split("\n");
    assert.match(out[0]!, /^NAME\s+LOGIN\s+MODEL\s+EFFORT\s+ARGS\s+CONFIG DIR$/);
    assert.match(out[1]!, new RegExp(`^acme\\s+a@acme\\.com \\(Org One\\)\\s+opus\\s+–\\s+--chrome\\s+${accDir("acme")}$`));
    assert.match(out[2]!, new RegExp(`^personal\\s+not logged in\\s+–\\s+–\\s+–\\s+${accDir("personal")}$`));
    assert.match(out[3]!, /^main\s+not logged in .*\.claude \(no CLAUDE_CONFIG_DIR\)$/);
  });

  it("shows each account's own login, or the credential that stands in for it", () => {
    sb.run(["add", "acme"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    sb.run(["add", "personal"]);
    let out = sb.run(["ls"], { env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-shell" } }).stdout.split("\n");
    assert.match(out[1]!, /^acme\s+a@acme\.com \(Org One\)\s/, "the shell's claude.ai login doesn't reach accounts");
    assert.match(out[2]!, /^personal\s+not logged in\s/);
    out = sb.run(["ls"], { env: { ANTHROPIC_API_KEY: "sk-ant-api03-shell" } }).stdout.split("\n");
    assert.match(out[1]!, /^acme\s+an API key\s/);
    assert.match(out[2]!, /^personal\s+an API key\s/);
  });
});

describe("rm", () => {
  beforeEach(() => {
    sb.run(["add", "acme"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    sb.run(["add", "other"], { env: { FAKE_CLAUDE_LOGIN: login("o@other.com", "org-2") } });
    sb.run(["other", "-p", "x"], { cwd: sb.root });
    sb.run(["acme", "-p", "x"], { cwd: sb.root });
  });

  it("stops the supervisor, logs out, keeps only the links in its folder and every shared file", () => {
    fs.writeFileSync(path.join(accDir("acme"), "projects", "keep.jsonl"), "conversation");
    fs.writeFileSync(path.join(sb.store, "history.jsonl"), "prompts\n");
    fs.writeFileSync(`${accDir("acme")}.lock`, "");
    fs.mkdirSync(path.join(accDir("acme"), "backups"));
    fs.writeFileSync(path.join(accDir("acme"), "settings.json"), "{}");
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    const calls = sb.fakeCalls().filter((c) => c.env.CLAUDE_CONFIG_DIR === accDir("acme"));
    assert.ok(calls.some((c) => c.argv.join(" ") === "daemon stop --any"));
    assert.ok(calls.some((c) => c.argv.join(" ") === "auth logout"));
    // The folder keeps its links, so paths recorded through it (saved tool outputs) still resolve.
    const left = fs.readdirSync(accDir("acme"));
    assert.ok(left.includes("projects") && left.includes("history.jsonl"), left.join(" "));
    assert.ok(left.every((n) => fs.lstatSync(path.join(accDir("acme"), n)).isSymbolicLink()), `only links: ${left.join(" ")}`);
    assert.equal(fs.readFileSync(path.join(accDir("acme"), "projects", "keep.jsonl"), "utf8"), "conversation");
    assert.match(res.stderr, /accounts\/acme keeps only its links into ~\/\.claude, so acme's old conversations can still open their saved long outputs; delete it with: xclaude rm acme/);
    assert.equal(fs.existsSync(`${accDir("acme")}.lock`), false);
    assert.equal(fs.readFileSync(path.join(sb.store, "projects", "keep.jsonl"), "utf8"), "conversation");
    assert.equal(fs.readFileSync(path.join(sb.store, "history.jsonl"), "utf8"), "prompts\n");
    assert.equal(config().accounts.acme, undefined);
    const state = JSON.parse(fs.readFileSync(path.join(sb.xhome, "state.json"), "utf8"));
    assert.equal(state.lastAccountByDir[sb.root], undefined);
    assert.equal(state.lastUsedAccount, null);
    assert.equal(fs.readlinkSync(path.join(accDir("other"), "projects")), path.join(sb.store, "projects"), "other accounts are untouched");
  });

  it("keeps the login with --keep-login", () => {
    sb.run(["rm", "acme", "-y", "--keep-login"]);
    assert.ok(!sb.fakeCalls().some((c) => c.argv.join(" ") === "auth logout"));
  });

  const loggedOut = () => sb.fakeCalls().some((c) => c.argv.join(" ") === "auth logout");

  it("logs out even when another identity has the same email (spike 14)", () => {
    fakeLogin(accDir("other"), { email: "a@acme.com", orgId: "org-9" });
    fakeLogin(sb.store, { email: "a@acme.com", orgId: "org-personal" });
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 0);
    assert.ok(loggedOut());
  });

  describe("with keepSameEmailLogin on", () => {
    const on = { XCLAUDE_SWITCHES: "keepSameEmailLogin=1" };

    it("doesn't log out while another identity has the same email", () => {
      fakeLogin(accDir("other"), { email: "a@acme.com", orgId: "org-9" });
      const res = sb.run(["rm", "acme", "-y"], { env: on });
      assert.equal(res.status, 0);
      assert.match(res.stderr, /not logging acme out: other is logged in with the same email \(a@acme\.com\)/);
      assert.ok(!loggedOut());
    });

    it("doesn't log out when another login can't be read", () => {
      const res = sb.run(["rm", "acme", "-y"], { env: { ...on, FAKE_CLAUDE_AUTH_FAIL: "other" } });
      assert.equal(res.status, 0);
      assert.match(res.stderr, /not logging acme out: couldn't read the login of other, which may use the same email/);
      assert.ok(!loggedOut());
    });

    it("counts the ~/.claude login as the same user even while main is off", () => {
      fakeLogin(sb.store, { email: "a@acme.com", orgId: "org-personal" });
      const res = sb.run(["rm", "acme", "-y"], { env: on });
      assert.match(res.stderr, /not logging acme out: the ~\/\.claude login is logged in with the same email/);
      assert.ok(!loggedOut());
    });
  });

  it("doesn't log out when its own login can't be read", () => {
    const res = sb.run(["rm", "acme", "-y"], { env: { FAKE_CLAUDE_AUTH_FAIL: "acme" } });
    assert.equal(res.status, 0);
    assert.match(res.stderr, /couldn't read acme's login .* so it isn't logged out; its login may remain/);
    assert.ok(!loggedOut());
  });

  it("deletes a removed account's leftover folder when run on the name again", () => {
    sb.run(["rm", "acme", "-y"]);
    let res = sb.run(["rm", "acme"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /deleting leftover folders needs a confirmation: run it in a terminal, or pass -y/);
    res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /deleted ~\/\.xclaude\/accounts\/acme/);
    assert.equal(fs.existsSync(accDir("acme")), false);
    assert.ok(fs.existsSync(path.join(sb.store, "projects")), "the store stays");
    res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /unknown account or command "acme"/);
  });

  it("deletes every leftover with --leftovers, but not one holding real content", () => {
    assert.match(sb.run(["rm", "--leftovers", "-y"]).stderr, /no leftover folders/);
    sb.run(["rm", "acme", "-y"]);
    sb.run(["rm", "other", "-y"]);
    // A real folder where a link was: it may hold conversations, so it's left alone.
    fs.rmSync(path.join(accDir("other"), "plans"));
    fs.mkdirSync(path.join(accDir("other"), "plans"));
    fs.writeFileSync(path.join(accDir("other"), "plans", "plan.md"), "the plan");
    let res = sb.run(["rm", "--leftovers", "-y"]);
    assert.equal(res.status, 1);
    assert.equal(fs.existsSync(accDir("acme")), false);
    assert.match(res.stderr, /not deleting ~\/\.xclaude\/accounts\/other: it holds more than links \(plans\)\. `xclaude add other` takes it back as an account, merging shared content into ~\/\.claude/);
    assert.equal(fs.readFileSync(path.join(accDir("other"), "plans", "plan.md"), "utf8"), "the plan");
    // Adding the account back merges it into ~/.claude; then the leftover goes.
    sb.run(["add", "other"]);
    assert.equal(fs.readFileSync(path.join(sb.store, "plans", "plan.md"), "utf8"), "the plan");
    sb.run(["rm", "other", "-y"]);
    res = sb.run(["rm", "--leftovers", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.existsSync(accDir("other")), false);
    assert.equal(sb.run(["rm", "--leftovers", "acme"]).status, 2);
  });

  it("deletes only folders that hold nothing but links", () => {
    const folder = (name: string, files: Record<string, string>) => {
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(accDir(name), rel)), { recursive: true });
        fs.writeFileSync(path.join(accDir(name), rel), text);
      }
    };
    folder("work", { ".credentials.json": "{}", ".claude.json": "{}" }); // a config entry lost, say
    folder("halfway", { ".xclaude-merge-projects-1-2-3/p/t.jsonl": "the only copy" });
    folder("work.bak", { "notes.txt": "a copy" });
    folder("Foo", { "x": "y" });
    const res = sb.run(["rm", "--leftovers", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /not deleting ~\/\.xclaude\/accounts\/work: it holds more than links \(\.claude\.json, \.credentials\.json\)/);
    assert.match(res.stderr, /not deleting ~\/\.xclaude\/accounts\/halfway: it holds more than links \(\.xclaude-merge-projects-1-2-3\)/);
    assert.match(res.stderr, /not deleting ~\/\.xclaude\/accounts\/work\.bak: that name couldn't be an account's/);
    for (const name of ["work", "halfway", "work.bak", "Foo"]) assert.ok(fs.existsSync(accDir(name)), name);
    assert.equal(sb.run(["rm", "work", "-y"]).status, 1);
    assert.equal(fs.readFileSync(path.join(accDir("halfway"), ".xclaude-merge-projects-1-2-3", "p", "t.jsonl"), "utf8"), "the only copy");
  });

  it("leaves a symlinked account folder alone", () => {
    const elsewhere = path.join(sb.root, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "keep.txt"), "mine");
    fs.rmSync(accDir("acme"), { recursive: true });
    fs.symlinkSync(elsewhere, accDir("acme"));
    let res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /not removing acme: ~\/\.xclaude\/accounts\/acme is a symlink/);
    assert.deepEqual(fs.readdirSync(elsewhere), ["keep.txt"]);
    // One pointing at ~/.claude would have every entry linked to itself.
    fs.mkdirSync(path.join(sb.store, "skills", "mine"), { recursive: true });
    fs.symlinkSync(sb.store, accDir("personal"));
    res = sb.run(["add", "personal"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /not adding personal: ~\/\.xclaude\/accounts\/personal is a symlink/);
    assert.ok(fs.lstatSync(path.join(sb.store, "skills")).isDirectory() && !fs.lstatSync(path.join(sb.store, "skills")).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(sb.store, "skills", "mine")));
    assert.equal(config().accounts.personal, undefined);
  });

  it("removes an account whose folder is already gone without making a new one", () => {
    fs.rmSync(accDir("acme"), { recursive: true });
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /removed acme; its folder was already gone/);
    assert.equal(fs.existsSync(accDir("acme")), false);
    assert.equal(config().accounts.acme, undefined);
  });

  it("keeps an account's own content under a name that isn't shared", () => {
    const cfg = config();
    cfg.share.remove = ["skills"];
    fs.writeFileSync(path.join(sb.xhome, "config.json"), JSON.stringify(cfg));
    sb.run(["acme", "-p", "x"], { cwd: sb.root }); // the launch turns skills into acme's own folder
    fs.mkdirSync(path.join(accDir("acme"), "skills", "mine"));
    fs.writeFileSync(path.join(accDir("acme"), "skills", "mine", "SKILL.md"), "my skill");
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /and acme's own skills \(not shared\)\. Move what you want to keep; then `xclaude rm acme` deletes the rest/);
    assert.equal(fs.readFileSync(path.join(accDir("acme"), "skills", "mine", "SKILL.md"), "utf8"), "my skill");
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 1, "not deleted while it holds that");
  });

  it("keeps a CLAUDE.md edited through /memory and files of its own", () => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "CLAUDE.md"), "shared\n");
    sb.run(["acme", "-p", "x"], { cwd: sb.root }); // the launch writes the stub
    fs.appendFileSync(path.join(accDir("acme"), "CLAUDE.md"), "my note\n");
    fs.writeFileSync(path.join(accDir("acme"), "statusline.sh"), "echo hi");
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /and acme's own CLAUDE\.md, statusline\.sh \(not shared\)/);
    assert.match(fs.readFileSync(path.join(accDir("acme"), "CLAUDE.md"), "utf8"), /my note/);
    assert.equal(fs.readFileSync(path.join(accDir("acme"), "statusline.sh"), "utf8"), "echo hi");
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 1, "not deleted while it holds them");
  });

  it("keeps a leftover while tmux sessions of its account still run", (t) => {
    if (!needTmux(sb, t)) return;
    sb.run(["tmux", "new", "busy", "--detach", "acme"]);
    assert.match(sb.run(["rm", "acme", "-y"]).stderr, /tmux sessions still running on acme \(left alone\): busy/);
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /not deleting ~\/\.xclaude\/accounts\/acme: tmux sessions of acme still run \(busy\); end them first/);
    assert.ok(fs.existsSync(accDir("acme")));
  });

  it("exits 130 when the confirmation is declined", async (t) => {
    if (!needTmux(sb, t)) return;
    const status = path.join(sb.root, "status");
    startPane(sb, "rm", `xclaude rm acme; echo $? > ${status}`);
    await waitFor(() => capture(sb, "rm").includes("[y/N]"), "the question");
    tmux(sb, ["send-keys", "-t", "rm", "n", "Enter"]);
    await waitFor(() => fs.existsSync(status), "rm to finish");
    assert.equal(fs.readFileSync(status, "utf8").trim(), "130");
    assert.ok(fs.existsSync(accDir("acme")), "nothing removed");
  });

  it("refuses while a shared entry isn't a correct link", () => {
    fs.rmSync(path.join(accDir("acme"), "skills"));
    fs.writeFileSync(path.join(accDir("acme"), "skills"), "a file where a link belongs");
    const res = sb.run(["rm", "acme", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /not removing acme: its links aren't all in place/);
    assert.ok(fs.existsSync(accDir("acme")));
    assert.ok(config().accounts.acme);
  });

  it("merges a left-behind real directory before deleting", () => {
    fs.rmSync(path.join(accDir("acme"), "plans"));
    fs.mkdirSync(path.join(accDir("acme"), "plans"));
    fs.writeFileSync(path.join(accDir("acme"), "plans", "plan.md"), "the plan");
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 0);
    assert.equal(fs.readFileSync(path.join(sb.store, "plans", "plan.md"), "utf8"), "the plan");
  });

  it("needs a confirmation or -y, and never removes main", () => {
    let res = sb.run(["rm", "acme"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /needs a confirmation: run it in a terminal, or pass -y/);
    res = sb.run(["rm", "main", "-y"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /main identity isn't removable/);
    assert.ok(fs.existsSync(accDir("acme")));
  });
});

describe("rename", () => {
  beforeEach(() => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }));
    sb.run(["add", "acme", "--model", "opus", "--inherit", "on"], { env: { FAKE_CLAUDE_LOGIN: login("a@acme.com") } });
    sb.run(["add", "other", "--inherit", "off"], { env: { FAKE_CLAUDE_LOGIN: login("o@other.com", "org-2") } });
    sb.run(["acme", "-p", "x"], { cwd: sb.root });
  });

  const state = () => JSON.parse(fs.readFileSync(path.join(sb.xhome, "state.json"), "utf8"));
  const onlyLinks = (dir: string) => {
    const names = fs.readdirSync(dir);
    assert.ok(names.includes("projects") && names.includes("history.jsonl"), names.join(" "));
    assert.ok(names.every((n) => fs.lstatSync(path.join(dir, n)).isSymbolicLink()), `only links: ${names.join(" ")}`);
  };

  it("moves the folder with its settings, defaults and state, and keeps links under the old name", () => {
    fs.writeFileSync(path.join(accDir("acme"), "projects", "keep.jsonl"), "conversation");
    fs.writeFileSync(path.join(accDir("acme"), "statusline.sh"), "echo hi");
    fs.writeFileSync(`${accDir("acme")}.lock`, "");
    const before = sb.fakeCalls().length;
    const res = sb.run(["rename", "acme", "work", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /renamed acme to work; its config dir is now ~\/\.xclaude\/accounts\/work/);
    assert.deepEqual(Object.keys(config().accounts), ["work", "other"], "same place in the order");
    assert.deepEqual(config().accounts.work, { model: "opus", effort: null, args: [], inherit: true });
    assert.equal(fs.readFileSync(path.join(accDir("work"), "statusline.sh"), "utf8"), "echo hi");
    assert.equal(fs.readFileSync(path.join(accDir("work"), "projects", "keep.jsonl"), "utf8"), "conversation");
    // Paths recorded through the old folder (saved tool outputs) still resolve.
    onlyLinks(accDir("acme"));
    assert.equal(fs.readFileSync(path.join(accDir("acme"), "projects", "keep.jsonl"), "utf8"), "conversation");
    assert.match(res.stderr, /~\/\.xclaude\/accounts\/acme keeps links into ~\/\.claude, so conversations from before can still open their saved long outputs; delete it with: xclaude rm acme/);
    assert.equal(fs.existsSync(`${accDir("acme")}.lock`), false);
    assert.ok(fs.existsSync(path.join(sb.xhome, "inherit", "work.json")), "what it took from ~/.claude/settings.json");
    assert.equal(fs.existsSync(path.join(sb.xhome, "inherit", "acme.json")), false);
    assert.equal(state().lastAccountByDir[sb.root], "work");
    assert.equal(state().lastUsedAccount, "work");
    // On Linux the login is a file in the folder and moves with it; on macOS it's a Keychain entry
    // keyed to the old path, so the account is logged out under that path first.
    const calls = sb.fakeCalls().slice(before);
    if (process.platform === "darwin") {
      assert.ok(calls.some((c) => c.argv.join(" ") === "auth logout" && c.env.CLAUDE_CONFIG_DIR === accDir("acme")));
      assert.match(res.stderr, /log work in again with `xclaude work auth login`/);
    } else {
      assert.deepEqual(calls, [], "no claude calls");
      assert.ok(fs.existsSync(path.join(accDir("work"), ".credentials.json")));
      assert.match(sb.run(["ls"]).stdout, /^work +a@acme\.com/m);
    }

    assert.equal(sb.run(["work", "-p", "y"], { cwd: sb.root }).status, 0);
    const launched = sb.fakeCalls().at(-1)!;
    assert.equal(launched.env.CLAUDE_CONFIG_DIR, accDir("work"));
    assert.equal(launched.env.XCLAUDE_ACCOUNT, "work");
    assert.match(sb.run(["acme"]).stderr, /unknown account or command "acme"/);
    assert.match(sb.run(["doctor"]).stdout, /accounts\/acme: links kept from the former account acme/);
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 0, "the leftover goes like any other");
    assert.equal(fs.existsSync(accDir("acme")), false);
  });

  it("refuses while something still runs in the account, and changes nothing", async () => {
    const child = spawn("/bin/sleep", ["30"], { env: { PATH: "/usr/bin:/bin", CLAUDE_CONFIG_DIR: accDir("acme") }, stdio: "ignore" });
    try {
      await once(child, "spawn");
      const res = sb.run(["rename", "acme", "work"]);
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, new RegExp(`not renaming acme: these still run as acme: ${child.pid} \\(sleep\\)\\. Quit its Claude Code sessions`));
      assert.ok(config().accounts.acme);
      assert.equal(config().accounts.work, undefined);
      assert.ok(fs.existsSync(path.join(accDir("acme"), ".credentials.json")));
      assert.equal(fs.existsSync(accDir("work")), false);
      assert.ok(!sb.fakeCalls().some((c) => c.argv.join(" ") === "auth logout"));
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("takes over a removed account's leftover, and renaming back works the same way", () => {
    sb.run(["rm", "other", "-y"]);
    let res = sb.run(["rename", "acme", "other", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(Object.keys(config().accounts), ["other"]);
    assert.ok(fs.lstatSync(path.join(accDir("other"), "settings.json")).isFile(), "acme's own files moved in");
    onlyLinks(accDir("acme"));
    res = sb.run(["rename", "other", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(Object.keys(config().accounts), ["acme"]);
    assert.ok(fs.lstatSync(path.join(accDir("acme"), "settings.json")).isFile());
    onlyLinks(accDir("other"));
  });

  it("refuses a new name whose folder holds more than links, or is a symlink", () => {
    fs.mkdirSync(accDir("work"));
    fs.writeFileSync(path.join(accDir("work"), ".credentials.json"), "{}");
    let res = sb.run(["rename", "acme", "work", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /accounts\/work already exists and holds more than links \(\.credentials\.json\); move it away, or pick another name/);
    fs.rmSync(accDir("work"), { recursive: true });
    fs.symlinkSync(sb.root, accDir("work"));
    res = sb.run(["rename", "acme", "work", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /accounts\/work already exists; move it away, or pick another name/);
    assert.ok(config().accounts.acme);
    assert.ok(fs.existsSync(path.join(accDir("acme"), ".credentials.json")));
  });

  it("validates before changing anything", () => {
    const usage: Array<[string[], RegExp]> = [
      [["rename"], /usage: xclaude rename <name> <new-name> \[-y\]/],
      [["rename", "acme"], /usage: xclaude rename/],
      [["rename", "acme", "b", "c"], /usage: xclaude rename/],
      [["rename", "main", "x"], /the main identity is the login in ~\/\.claude, and its name is fixed/],
      [["rename", "nope", "x"], /unknown account or command "nope"/],
      [["rename", "acme", "acme"], /acme is already called that/],
      [["rename", "acme", "Work"], /isn't a valid account name/],
      [["rename", "acme", "tmux"], /reserved: it's an xclaude command/],
      [["rename", "acme", "main"], /reserved for the main identity/],
    ];
    for (const [args, message] of usage) {
      const res = sb.run(args);
      assert.equal(res.status, 2, args.join(" "));
      assert.match(res.stderr, message, args.join(" "));
    }
    const res = sb.run(["rename", "acme", "other", "-y"]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /account "other" already exists; pick another name/);
    assert.deepEqual(Object.keys(config().accounts), ["acme", "other"]);
  });

  it("renames an account whose folder is gone without making one", () => {
    fs.rmSync(accDir("acme"), { recursive: true });
    assert.equal(sb.run(["rename", "acme", "work", "-y"]).status, 0);
    assert.deepEqual(Object.keys(config().accounts), ["work", "other"]);
    assert.equal(fs.existsSync(accDir("work")), false);
    assert.equal(fs.existsSync(accDir("acme")), false);
  });

  it("keeps an account named like a newer command working, and renames it", () => {
    const raw = config();
    raw.accounts = { rename: raw.accounts.acme, other: raw.accounts.other };
    fs.writeFileSync(path.join(sb.xhome, "config.json"), JSON.stringify(raw));
    fs.renameSync(accDir("acme"), accDir("rename"));
    assert.match(sb.run(["ls"]).stdout, /^rename /m, "the config still loads");
    assert.match(sb.run(["doctor"]).stdout, /"rename" is also an xclaude command now, so launch it from the picker, or rename it: xclaude rename rename <new-name>/);
    const res = sb.run(["rename", "rename", "acme", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(Object.keys(config().accounts), ["acme", "other"]);
    assert.equal(sb.run(["rm", "rename", "-y"]).status, 0, "its leftover can be deleted");
    assert.equal(fs.existsSync(accDir("rename")), false);
  });

  it("moves its tmux sessions to the new name", async (t) => {
    if (!needTmux(sb, t)) return;
    const before = sb.fakeCalls().length;
    sb.run(["tmux", "new", "api", "--detach", "acme"]);
    // The session's shell runs `xclaude acme`, which starts the fake claude; wait until it has quit,
    // since rename refuses while it runs.
    let pid = 0;
    await waitFor(() => {
      pid = sb.fakeCalls().slice(before).find((c) => c.argv[0] !== "--help" && c.env.XCLAUDE_ACCOUNT === "acme")?.pid ?? 0;
      return pid !== 0;
    }, "claude to start in the session");
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, "claude to quit");
    const res = sb.run(["rename", "acme", "work", "-y"]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /tmux sessions now on work: api \(a command already typed in them still says acme\)/);
    assert.match(sb.run(["tmux", "ls"]).stdout, /^api +work /m);
    assert.match(tmux(sb, ["list-sessions", "-F", "#{session_name}"]).stdout, /^xclaude-work_api$/m);
    assert.match(tmux(sb, ["show-options", "-t", "xclaude-work_api", "-v", "status-right"]).stdout, /^\[work\] /);
    // rm on the old name's leftover no longer sees a session of acme.
    assert.equal(sb.run(["rm", "acme", "-y"]).status, 0);
  });
});

describe("the question whether an account takes ~/.claude's setup", () => {
  beforeEach(() => {
    fs.mkdirSync(sb.store, { recursive: true });
    fs.writeFileSync(path.join(sb.store, "settings.json"), JSON.stringify({ permissions: { allow: ["Read"] } }));
    fs.writeFileSync(path.join(sb.home, ".claude.json"), JSON.stringify({ mcpServers: { jira: { type: "http", url: "https://jira.example.com/mcp" } } }));
    fs.mkdirSync(sb.xhome, { recursive: true });
    fs.writeFileSync(path.join(sb.xhome, "config.json"), JSON.stringify({ accounts: { acme: {} } }));
  });

  const status = () => path.join(sb.root, "status");
  const finish = async (session: string) => {
    await waitFor(() => fs.existsSync(status()), "xclaude to finish", 10_000, () => capture(sb, session));
    const code = fs.readFileSync(status(), "utf8").trim();
    fs.rmSync(status());
    return code;
  };

  it("asks on the first launch in a terminal, keeps the answer and doesn't ask again", async (t) => {
    if (!needTmux(sb, t)) return;
    startPane(sb, "q1", `xclaude acme; echo $? > ${status()}`);
    await waitFor(() => capture(sb, "q1").includes("Take it into acme?"), "the question", 10_000, () => capture(sb, "q1"));
    const screen = capture(sb, "q1");
    assert.match(screen, /acme can take what you set up for plain claude in ~\/\.claude:/);
    assert.match(screen, /settings {2}permissions/);
    assert.match(screen, /MCP {7}jira/);
    assert.match(screen, /❯ 1 {2}Yes/);
    tmux(sb, ["send-keys", "-t", "q1", "Escape"]);
    assert.equal(await finish("q1"), "130", "Esc cancels the launch");
    assert.equal(config().accounts.acme.inherit, undefined);
    assert.equal(sb.fakeCalls().filter((c) => c.argv[0] !== "--help").length, 0);

    startPane(sb, "q2", `xclaude acme; echo $? > ${status()}`);
    await waitFor(() => capture(sb, "q2").includes("Take it into acme?"), "the question again");
    tmux(sb, ["send-keys", "-t", "q2", "Enter"]);
    assert.equal(await finish("q2"), "0");
    assert.equal(config().accounts.acme.inherit, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(accDir("acme"), "settings.json"), "utf8")), { permissions: { allow: ["Read"] } });
    assert.match(sb.fakeCalls().at(-1)!.argv[0]!, /^--mcp-config=/);

    startPane(sb, "q3", `xclaude acme; echo $? > ${status()}; sleep 30`);
    assert.equal(await finish("q3"), "0");
    assert.doesNotMatch(capture(sb, "q3"), /Take it into acme\?/, "asked once");
  });

  it("asks in add too, and No takes nothing", async (t) => {
    if (!needTmux(sb, t)) return;
    startPane(sb, "a", `xclaude add beta; echo $? > ${status()}`);
    await waitFor(() => capture(sb, "a").includes("Take it into beta?"), "the question", 10_000, () => capture(sb, "a"));
    tmux(sb, ["send-keys", "-t", "a", "2", "Enter"]);
    assert.equal(await finish("a"), "0");
    assert.equal(config().accounts.beta.inherit, false);
    assert.ok(!fs.existsSync(path.join(accDir("beta"), "settings.json")));
    assert.match(sb.run(["set", "beta"]).stdout, /inherit off/);
  });
});
