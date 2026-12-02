// ~/.xclaude/state.json. Managed by xclaude and written atomically;
// a missing or corrupt file reads as empty, and losing an update is harmless.
import { writeFileAtomic, readFileOrNull } from "./fsutil.ts";
import { ensureXHome, type Paths } from "./paths.ts";

export interface State {
  installedVersion: string | null;
  lastAccountByDir: Record<string, string>;
  lastUsedAccount: string | null;
  seenUnknownEntries: Record<string, string[]>;
  /** Per account, the plugins xclaude added to its settings.json as off (link/plugins.ts). */
  listedPlugins: Record<string, string[]>;
  /** Per account, the plugins xclaude turned on in its settings.json because ~/.claude has them on. */
  turnedOnPlugins: Record<string, string[]>;
  /** Accounts told, at a launch without a terminal, how to choose whether they take ~/.claude's setup. */
  inheritNoted: string[];
  /** Per account, the credential variables in the shell its launches have mentioned (launch/env.ts). */
  credentialNoted: Record<string, string[]>;
}

/** lastAccountByDir keeps the most recently used directories only. */
const MAX_DIRS = 500;

export function emptyState(): State {
  return {
    installedVersion: null,
    lastAccountByDir: {},
    lastUsedAccount: null,
    seenUnknownEntries: {},
    listedPlugins: {},
    turnedOnPlugins: {},
    inheritNoted: [],
    credentialNoted: {},
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function loadState(paths: Paths): State {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileOrNull(paths.state) ?? "{}");
  } catch {
    return emptyState();
  }
  const state = emptyState();
  if (!isRecord(raw)) return state;
  if (typeof raw.installedVersion === "string") state.installedVersion = raw.installedVersion;
  if (typeof raw.lastUsedAccount === "string") state.lastUsedAccount = raw.lastUsedAccount;
  if (isRecord(raw.lastAccountByDir)) {
    for (const [dir, name] of Object.entries(raw.lastAccountByDir)) {
      if (typeof name === "string") state.lastAccountByDir[dir] = name;
    }
  }
  if (isRecord(raw.seenUnknownEntries)) {
    for (const [name, entries] of Object.entries(raw.seenUnknownEntries)) {
      if (Array.isArray(entries)) state.seenUnknownEntries[name] = entries.filter((e) => typeof e === "string");
    }
  }
  for (const key of ["listedPlugins", "turnedOnPlugins", "credentialNoted"] as const) {
    const lists = raw[key];
    if (!isRecord(lists)) continue;
    for (const [name, ids] of Object.entries(lists)) {
      if (Array.isArray(ids)) state[key][name] = ids.filter((id) => typeof id === "string");
    }
  }
  if (Array.isArray(raw.inheritNoted)) state.inheritNoted = raw.inheritNoted.filter((name) => typeof name === "string");
  return state;
}

export function saveState(paths: Paths, state: State): void {
  ensureXHome(paths);
  writeFileAtomic(paths.state, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

/** Reads, changes and writes the state in one go, to keep the lost-update window small. */
export function updateState(paths: Paths, change: (state: State) => void): State {
  const state = loadState(paths);
  change(state);
  saveState(paths, state);
  return state;
}

/** Records the account used in a directory. */
export function recordUse(state: State, dir: string, account: string): void {
  delete state.lastAccountByDir[dir]; // re-insert so the newest comes last
  state.lastAccountByDir[dir] = account;
  const dirs = Object.keys(state.lastAccountByDir);
  for (const old of dirs.slice(0, Math.max(0, dirs.length - MAX_DIRS))) delete state.lastAccountByDir[old];
  state.lastUsedAccount = account;
}

/** Drops every mention of a removed account. */
export function forgetAccount(state: State, account: string): void {
  for (const [dir, name] of Object.entries(state.lastAccountByDir)) {
    if (name === account) delete state.lastAccountByDir[dir];
  }
  if (state.lastUsedAccount === account) state.lastUsedAccount = null;
  delete state.seenUnknownEntries[account];
  delete state.listedPlugins[account];
  delete state.turnedOnPlugins[account];
  state.inheritNoted = state.inheritNoted.filter((name) => name !== account);
  delete state.credentialNoted[account];
}

/** Moves every mention of an account to its new name, after dropping what's left of an earlier account of that name. */
export function renameInState(state: State, from: string, to: string): void {
  forgetAccount(state, to);
  for (const [dir, name] of Object.entries(state.lastAccountByDir)) {
    if (name === from) state.lastAccountByDir[dir] = to;
  }
  if (state.lastUsedAccount === from) state.lastUsedAccount = to;
  for (const key of ["seenUnknownEntries", "listedPlugins", "turnedOnPlugins", "credentialNoted"] as const) {
    if (!Object.hasOwn(state[key], from)) continue;
    state[key][to] = state[key][from]!;
    delete state[key][from];
  }
  state.inheritNoted = state.inheritNoted.map((name) => (name === from ? to : name));
}
