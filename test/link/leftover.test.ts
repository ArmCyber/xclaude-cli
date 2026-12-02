// Leftover folders of removed and renamed accounts: what counts as one, and what rm and rename keep.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { defaultConfig } from "../../src/core/config.ts";
import { resolvePaths } from "../../src/core/paths.ts";
import { keepOnlyLinks, leaveLinks, leftoverNames, strayFolders } from "../../src/link/leftover.ts";
import { STUB_TEXT } from "../../src/link/stub.ts";
import { shareTable } from "../../src/link/table.ts";
import { SWITCHES } from "../../src/switches.ts";
import { removeTemp, tempDir } from "../helpers/tmp.ts";

let root: string;
beforeEach(() => {
  root = tempDir();
});
afterEach(() => removeTemp(root));

const setup = () => {
  const paths = resolvePaths({ HOME: root });
  fs.mkdirSync(paths.accounts, { recursive: true });
  fs.mkdirSync(path.join(paths.store, "projects"), { recursive: true });
  return paths;
};
const table = () => shareTable(defaultConfig(), SWITCHES);

describe("strayFolders", () => {
  it("tells leftovers from folders that hold more, strays and links", () => {
    const paths = setup();
    const config = defaultConfig();
    config.accounts.acme = { model: null, effort: null, args: [] };
    const make = (name: string) => fs.mkdirSync(path.join(paths.accounts, name));
    for (const name of ["acme", "old", "busy", "work.bak"]) make(name);
    fs.symlinkSync(path.join(paths.store, "projects"), path.join(paths.accounts, "old", "projects"));
    fs.writeFileSync(path.join(paths.accounts, "old", ".DS_Store"), "");
    fs.writeFileSync(path.join(paths.accounts, "busy", ".credentials.json"), "{}");
    fs.symlinkSync(root, path.join(paths.accounts, "linked"));
    fs.mkdirSync(path.join(paths.accounts, "gone.lock"));
    const kinds = Object.fromEntries(strayFolders(paths, config).map((f) => [f.name, [f.kind, f.entries]]));
    assert.deepEqual(kinds, {
      busy: ["content", [".credentials.json"]],
      linked: ["link", []],
      old: ["leftover", []],
      "work.bak": ["stray", []],
    });
    assert.deepEqual(leftoverNames(paths, config), ["old"]);
  });
});

describe("keepOnlyLinks", () => {
  it("keeps the links and the account's own content under shared names, drops the rest", () => {
    const paths = setup();
    const dir = path.join(paths.accounts, "acme");
    fs.mkdirSync(path.join(dir, "skills", "mine"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "mine", "SKILL.md"), "mine");
    fs.mkdirSync(path.join(dir, "plans")); // empty: nothing to keep
    fs.symlinkSync(path.join(paths.store, "projects"), path.join(dir, "projects"));
    fs.writeFileSync(path.join(dir, ".credentials.json"), "{}");
    fs.mkdirSync(path.join(dir, "backups"));
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), STUB_TEXT);
    assert.deepEqual(keepOnlyLinks(dir, table()), { kept: true, content: ["skills"] });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["projects", "skills"]);
    assert.ok(fs.existsSync(path.join(paths.store, "projects")), "the store is untouched");
  });

  it("keeps a CLAUDE.md with more than the stub and files xclaude doesn't know, but not its own settings", () => {
    const paths = setup();
    const dir = path.join(paths.accounts, "acme");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), `${STUB_TEXT}Prefer short answers.\n`);
    fs.writeFileSync(path.join(dir, "statusline.sh"), "echo hi");
    fs.writeFileSync(path.join(dir, "empty-notes.md"), "");
    fs.writeFileSync(path.join(dir, "settings.json"), "{}");
    fs.writeFileSync(path.join(dir, "keybindings.json"), "{}");
    fs.writeFileSync(path.join(dir, "daemon.log.1"), "log");
    fs.writeFileSync(path.join(dir, ".xclaude-tmp-x"), "temp");
    assert.deepEqual(keepOnlyLinks(dir, table()), { kept: true, content: ["CLAUDE.md", "statusline.sh"] });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["CLAUDE.md", "statusline.sh"]);
  });

  it("removes a folder left with nothing, and refuses a symlinked one", () => {
    const paths = setup();
    const dir = path.join(paths.accounts, "acme");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".claude.json"), "{}");
    assert.deepEqual(keepOnlyLinks(dir, table()), { kept: false, content: [] });
    assert.equal(fs.existsSync(dir), false);
    fs.symlinkSync(paths.store, dir);
    assert.throws(() => keepOnlyLinks(dir, table()), /is a symlink/);
    assert.ok(fs.existsSync(path.join(paths.store, "projects")));
  });
});

describe("leaveLinks", () => {
  it("makes a folder with only the moved folder's links into ~/.claude, which counts as a leftover", () => {
    const paths = setup();
    const moved = path.join(paths.accounts, "work");
    fs.mkdirSync(moved);
    fs.symlinkSync(path.join(paths.store, "projects"), path.join(moved, "projects"));
    fs.symlinkSync(path.join(paths.store, "history.jsonl"), path.join(moved, "history.jsonl"));
    fs.writeFileSync(path.join(moved, ".credentials.json"), "{}");
    fs.mkdirSync(path.join(moved, "skills")); // a real folder where a link belongs: it moved, and isn't copied
    fs.symlinkSync("/elsewhere", path.join(moved, "statusline.sh")); // not a shared name
    const dir = path.join(paths.accounts, "acme");
    assert.equal(leaveLinks(dir, moved, table()), true);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["history.jsonl", "projects"]);
    assert.equal(fs.readlinkSync(path.join(dir, "projects")), path.join(paths.store, "projects"));
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    const config = defaultConfig();
    config.accounts.work = { model: null, effort: null, args: [] };
    assert.deepEqual(leftoverNames(paths, config), ["acme"]);
  });

  it("makes nothing without links, or when the name was taken meanwhile", () => {
    const paths = setup();
    const moved = path.join(paths.accounts, "work");
    fs.mkdirSync(moved);
    const dir = path.join(paths.accounts, "acme");
    assert.equal(leaveLinks(dir, moved, table()), false);
    assert.equal(fs.existsSync(dir), false);
    fs.symlinkSync(path.join(paths.store, "projects"), path.join(moved, "projects"));
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "mine"), "x");
    assert.equal(leaveLinks(dir, moved, table()), false);
    assert.deepEqual(fs.readdirSync(dir), ["mine"]);
  });

  it("counts a folder named after a later command as a leftover, so rm can delete it", () => {
    const paths = setup();
    fs.mkdirSync(path.join(paths.accounts, "rename"));
    fs.symlinkSync(path.join(paths.store, "projects"), path.join(paths.accounts, "rename", "projects"));
    assert.deepEqual(leftoverNames(paths, defaultConfig()), ["rename"]);
  });
});
