// Local state in ~/.cashtin (or $CASHTIN_HOME):
//   pass.json   the payment key, encrypted under your passphrase (same file since 0.1.0)
//   FROZEN      present while the wallet is frozen
//   vault/      everything else, encrypted with a second key that can't pay
//     keys.json      the data key and the owner key, encrypted under your passphrase
//     policy         limits, merchants, agents. Signed with the owner key, so only the passphrase can change it
//     guard.log      the least needed to never pay twice or lose count of a budget. Never deleted
//     history.log    what people read: places, receipts, refusals. `history clear` empties it
//     requests.log   calls that wait for your approval, and your answers
//     grants/        one file per agent: the keys it needs, encrypted under that agent's own token
// A log line is bound to its position, and a separate head records how many lines there are. So a changed,
// missing or shortened file is noticed. The wallet then stops paying; it never starts again from zero.
// Copying back a complete older folder can't be noticed this way.
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { parseUsdg } from "./money.js";
import { ASKS, DAY_MS, LIMIT_KEYS, MAIN, PassError, placeOf, type AgentRule, type Entry, type Policy } from "./policy.js";
import { ROBINHOOD, railOf } from "./chain.js";
import { derive, mac, newKdf, newOwnerKey, open, ownerSign, ownerSigned, seal, type Kdf } from "./seal.js";

export const home = () => process.env.CASHTIN_HOME || join(homedir(), ".cashtin");
const passFile = () => join(home(), "pass.json");
const vaultDir = () => join(home(), "vault");
const frozenFile = () => join(home(), "FROZEN");
const oldLedger = () => join(home(), "ledger.jsonl");
const oldCaps = () => join(home(), "caps.json");

const damaged = (what: string) =>
  new PassError("vault_damaged", `${what} can't be read or was changed outside the wallet. Nothing was signed, and no budget was reset. Restore your backup with \`cashtin-wallet restore\`, or run \`cashtin-wallet repair\` to see what is left.`);

function mkdir(path: string) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** Either the old file or the complete new one, also after a crash. */
function writeAtomic(path: string, data: string) {
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    /* Windows: the user profile's ACLs apply instead */
  }
}

// ---------- lock ----------

const LOCK_STALE_MS = 15_000; // held only while checking limits and signing, never during a request

/** One wallet process at a time (CLI, MCP servers, owner page), so two of them can't spend the same remaining budget. */
export async function withLock<T>(fn: () => Promise<T> | T): Promise<T> {
  mkdir(home());
  const path = join(home(), "ledger.lock");
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      const age = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > LOCK_STALE_MS) rmSync(path, { force: true });
      else if (Date.now() > deadline) throw new PassError("busy", "Another wallet process is busy. Nothing was signed; try again.");
      else await new Promise((r) => setTimeout(r, 25));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(path, { force: true });
  }
}

// ---------- sealed logs ----------

class SealedLog<T extends object> {
  constructor(
    private dir: string,
    private name: string,
    private key: Buffer,
  ) {}
  private get path() {
    return join(this.dir, `${this.name}.log`);
  }
  private get headPath() {
    return join(this.dir, `${this.name}.head`);
  }

  private load(): { items: T[]; good: number; count: number } {
    const fail = () => damaged(`${this.name}.log`);
    const raw = existsSync(this.path) ? readFileSync(this.path, "utf8") : "";
    if (!existsSync(this.headPath)) {
      if (raw) throw fail();
      return { items: [], good: 0, count: 0 };
    }
    let count: number;
    try {
      count = Number(JSON.parse(open(this.key, `${this.name}.head`, readFileSync(this.headPath, "utf8")).toString()).n);
    } catch {
      throw fail();
    }
    const items: T[] = [];
    let good = 0;
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try {
        items.push(JSON.parse(open(this.key, `${this.name}:${items.length}`, line).toString()));
      } catch {
        // Only the line being written during a crash may be broken. Nothing is sent before its line and the head are on disk.
        if (items.length < count) throw fail();
        break;
      }
      good += line.length + 1;
    }
    // One more than the head is a crash between the line and the head.
    if (items.length < count || items.length > count + 1) throw fail();
    return { items, good, count };
  }

  read = () => this.load().items;

  /** Returns only after the line and the new count are on disk. Call it inside withLock(). */
  append(item: T) {
    const { items, good } = this.load();
    const fd = openSync(this.path, existsSync(this.path) ? "r+" : "w", 0o600);
    try {
      ftruncateSync(fd, good);
      writeSync(fd, seal(this.key, `${this.name}:${items.length}`, JSON.stringify(item)) + "\n", good);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.setHead(items.length + 1);
  }

  private setHead(n: number) {
    writeAtomic(this.headPath, seal(this.key, `${this.name}.head`, JSON.stringify({ n })));
  }

  /** Replaces the whole log (new vault, restore, clearing history). */
  write(items: T[]) {
    rmSync(this.headPath, { force: true });
    writeAtomic(this.path, items.map((x, i) => seal(this.key, `${this.name}:${i}`, JSON.stringify(x)) + "\n").join(""));
    this.setHead(items.length);
  }

  /** Whatever can still be read, for `repair`. */
  salvage(): T[] {
    const out: T[] = [];
    if (!existsSync(this.path)) return out;
    readFileSync(this.path, "utf8").split("\n").forEach((line, i) => {
      try {
        if (line) out.push(JSON.parse(open(this.key, `${this.name}:${i}`, line).toString()));
      } catch {
        /* lost */
      }
    });
    return out;
  }
}

// ---------- records ----------

// signed       signature made, no result recorded yet
// unconfirmed  sent; the chain has not shown the transfer (a 2xx, a receipt or a hash is not proof)
// not_charged  the merchant says nothing was taken; rejected: it answered 402 again; error: no answer came
// settled      the chain shows this exact transfer. released: the chain shows it can never happen.
// Only the last two are final, and only with `proof`.
export type Status = "signed" | "unconfirmed" | "not_charged" | "rejected" | "error" | "released" | "settled";

export type Guard = {
  id: string; // the authorization nonce; "hold:…" for a hold
  at?: number;
  amount?: string; // base units
  network?: string;
  payTo?: string;
  host?: string; // host, till, offer and request are keyed hashes: equal or not, nothing to read
  till?: string;
  offer?: string;
  request?: string;
  agent?: string;
  status?: Status;
  proof?: "chain";
  answered?: boolean;
  validBefore?: number; // unix seconds
  until?: number; // holds only
};
export type Payment = Guard & { at: number; amount: string; network: string; payTo: string; agent: string; status: Status };
export type History = { id?: string; at: number; place?: string; agent?: string; http?: number; tx?: string | null; receipt?: string | null; blocked?: string; amount?: string; network?: string };
export type RequestLine = { id: string; at?: number; agent?: string; place?: string; amount?: string; network?: string; payTo?: string; why?: string[]; context?: string; decision?: "approved" | "denied"; until?: number; sig?: string; used?: boolean };

/** Closed by proof from the chain. Everything else stays counted and is looked up again. */
export const isFinal = (p: { status?: string; proof?: string }) => (p.status === "released" || p.status === "settled") && p.proof === "chain";

function merge(lines: Guard[]): Payment[] {
  const by = new Map<string, Payment>();
  for (const l of lines) {
    const prev = by.get(l.id);
    if (prev && isFinal(prev) && !isFinal(l)) continue;
    by.set(l.id, { ...prev, ...l, at: prev?.at ?? l.at } as Payment);
  }
  return [...by.values()];
}

const entryOf = (p: Payment): Entry => ({ at: p.at, amount: BigInt(p.amount), network: p.network, host: p.host ?? "", till: p.till ?? "", offer: p.offer ?? "", payTo: p.payTo, agent: p.agent, released: p.status === "released", settled: p.status === "settled" && isFinal(p), ...(p.until !== undefined ? { until: p.until } : {}) });

// ---------- policy ----------

/** New wallets pay nobody until the owner lists a merchant or approves a call. */
export const newPolicy = (): Policy => ({ version: 2, perCall: "0.05", perDay: "5.00", perMerchant: "1.00", perRecipient: "1.00", perTill: "1.00", perDayByNetwork: {}, allow: [], networks: [ROBINHOOD], ask: [...ASKS], agents: {} });

function checkPolicy(p: Policy): Policy {
  for (const k of LIMIT_KEYS) parseUsdg(p[k]);
  for (const v of Object.values(p.perDayByNetwork)) parseUsdg(v);
  for (const a of Object.values(p.agents)) for (const v of [a.perCall, a.perDay, a.total]) if (v !== undefined) parseUsdg(v);
  if (!p.networks.length || !p.networks.every((n) => railOf(n))) throw new Error("Unknown network in the policy.");
  return p;
}

// ---------- the vault ----------

type Keys = { version: 2; address: string; kdf: Kdf; owner: string; ownerPub: string };
type Secrets = { data: string; ownerSecret: string };
type Grant = { data: string; payment: Hex; ownerPub: string; address: string };

const TOKEN = /^cashtin_agent_([a-z0-9]{8})_([0-9a-f]{64})$/;

export class Vault {
  readonly guard: SealedLog<Guard>;
  readonly history: SealedLog<History>;
  readonly requests: SealedLog<RequestLine>;
  private constructor(
    private dir: string,
    readonly address: string,
    /** Whose session this is: "main" with the passphrase, else the id of an agent's grant. */
    readonly agent: string,
    private data: Buffer,
    private ownerPub: string,
    private ownerSecret: string | null,
    /** Unlocks the payment key for one signature. It isn't kept in memory between calls. */
    private payment: () => Hex,
  ) {
    this.guard = new SealedLog(dir, "guard", data);
    this.history = new SealedLog(dir, "history", data);
    this.requests = new SealedLog(dir, "requests", data);
  }

  // ----- open -----

  /** The owner's session. An older wallet is upgraded first. */
  static async open(passphrase: string): Promise<Vault> {
    const key = unlockPass(passphrase); // a wrong passphrase stops here, before anything is touched
    if (!existsSync(vaultDir())) await withLock(() => (existsSync(vaultDir()) ? undefined : upgrade(key, passphrase)));
    const v = Vault.at(vaultDir(), passphrase, () => unlockPass(passphrase));
    if (existsSync(oldLedger())) await withLock(() => sealOldFiles(v)); // an upgrade that was interrupted after its last step
    return v;
  }

  static at(dir: string, passphrase: string, payment: () => Hex): Vault {
    let k: Keys, s: Secrets;
    try {
      k = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
    } catch {
      throw damaged("vault/keys.json");
    }
    try {
      s = JSON.parse(open(derive(passphrase, k.kdf), "keys", k.owner).toString());
    } catch {
      throw new PassError("wrong_passphrase", "Wrong passphrase, or vault/keys.json is damaged.");
    }
    return new Vault(dir, k.address, MAIN, Buffer.from(s.data, "hex"), k.ownerPub, s.ownerSecret, payment);
  }

  /** An agent's session. The token decides which agent it is; there is nothing to choose or rename. */
  static openAgent(token: string): Vault {
    const m = TOKEN.exec(token.trim());
    if (!m) throw new PassError("bad_token", "That is not an agent token.");
    const read = (): Grant => {
      const file = join(vaultDir(), "grants", `${m[1]}.json`);
      if (!existsSync(file)) throw new PassError("agent_revoked", "This agent has no permission any more. Nothing was signed.");
      try {
        return JSON.parse(open(Buffer.from(m[2], "hex"), `grant:${m[1]}`, readFileSync(file, "utf8")).toString());
      } catch {
        throw new PassError("bad_token", "The agent token doesn't fit this wallet.");
      }
    };
    const g = read();
    return new Vault(vaultDir(), g.address, m[1], Buffer.from(g.data, "hex"), g.ownerPub, null, () => read().payment);
  }

  account = () => privateKeyToAccount(this.payment());
  get isOwner() {
    return this.ownerSecret !== null;
  }
  key = (label: string, v: string) => mac(this.data, label, v);

  // ----- policy -----

  policy(): Policy {
    try {
      const { doc, sig } = JSON.parse(open(this.data, "policy", readFileSync(join(this.dir, "policy"), "utf8")).toString());
      if (!ownerSigned(this.ownerPub, doc, sig)) throw new Error();
      return checkPolicy(JSON.parse(doc));
    } catch {
      throw damaged("vault/policy");
    }
  }

  savePolicy(p: Policy) {
    if (!this.ownerSecret) throw new PassError("owner_only", "Only the owner can change the rules, with the passphrase.");
    const doc = JSON.stringify(checkPolicy(p));
    writeAtomic(join(this.dir, "policy"), seal(this.data, "policy", JSON.stringify({ doc, sig: ownerSign(this.ownerSecret, doc) })));
  }

  async changePolicy(fn: (p: Policy) => void): Promise<Policy> {
    return withLock(() => {
      const p = this.policy();
      fn(p);
      this.savePolicy(p);
      return p;
    });
  }

  // ----- payments -----

  payments = (): Payment[] => merge(this.guard.read());
  entries = (): Entry[] => this.payments().map(entryOf);
  /** History is for reading. When it is damaged, payments go on and this says so. */
  historyById(): { by: Map<string, History>; blocked: History[]; unreadable: boolean } {
    let lines: History[] = [], unreadable = false;
    try {
      lines = this.history.read();
    } catch {
      unreadable = true;
    }
    const by = new Map<string, History>();
    for (const l of lines) if (l.id) by.set(l.id, { ...by.get(l.id), ...l, at: by.get(l.id)?.at ?? l.at });
    return { by, blocked: lines.filter((l) => l.blocked), unreadable };
  }
  note(h: History) {
    try {
      this.history.append(h);
    } catch {
      /* a damaged history must not stop the record in guard.log */
    }
  }

  /** Keeps budget reserved without a payment: after a restore or a repair, when payments may be missing. */
  hold(amount: bigint, hours = 24) {
    if (amount > 0n) this.guard.append({ id: `hold:${randomBytes(6).toString("hex")}`, at: Date.now(), amount: amount.toString(), network: ROBINHOOD, payTo: "", agent: MAIN, status: "unconfirmed", until: Date.now() + hours * 3_600_000 });
  }
  /** Fills the 24-hour budget up, so a gap in the records can't be spent a second time. */
  holdRest() {
    const spent = this.entries().filter((e) => !e.released && (e.until !== undefined ? Date.now() < e.until : Date.now() - e.at <= DAY_MS)).reduce((s, e) => s + e.amount, 0n);
    this.hold(parseUsdg(this.policy().perDay) - spent);
  }

  // ----- approvals -----

  pendingRequests(): (RequestLine & { state: "waiting" | "approved" | "denied" | "used" | "expired" })[] {
    const by = new Map<string, RequestLine>();
    for (const l of this.requests.read()) by.set(l.id, { ...by.get(l.id), ...l, at: by.get(l.id)?.at ?? l.at });
    return [...by.values()].map((r) => ({ ...r, state: r.used ? "used" : r.decision === "denied" ? "denied" : r.decision === "approved" ? (Date.now() < r.until! ? "approved" : "expired") : Date.now() - r.at! < DAY_MS ? "waiting" : "expired" }));
  }
  /** An approval counts only with the owner's signature over this exact call. */
  approvalFor = (context: string) => this.pendingRequests().find((r) => r.state === "approved" && r.context === context && ownerSigned(this.ownerPub, approvalText(r.id, r.context!, r.until!), r.sig ?? ""));

  async decide(id: string, decision: "approved" | "denied", minutes = 10) {
    if (!this.ownerSecret) throw new PassError("owner_only", "Only the owner can answer a request, with the passphrase.");
    return withLock(() => {
      const r = this.pendingRequests().find((x) => x.id === id);
      if (!r || r.state !== "waiting") throw new PassError("no_request", `No request ${id} is waiting.`);
      const until = Date.now() + minutes * 60_000;
      this.requests.append(decision === "approved" ? { id, decision, until, sig: ownerSign(this.ownerSecret!, approvalText(id, r.context!, until)) } : { id, decision });
      return { ...r, decision, until };
    });
  }

  // ----- agents -----

  async addAgent(rule: AgentRule): Promise<{ id: string; token: string }> {
    const id = randomBytes(8).toString("hex").slice(0, 8), secret = randomBytes(32);
    await this.changePolicy((p) => {
      if (Object.values(p.agents).some((a) => a.name === rule.name)) throw new Error(`There is already an agent "${rule.name}".`);
      p.agents[id] = rule;
    });
    const g: Grant = { data: this.data.toString("hex"), payment: this.payment(), ownerPub: this.ownerPub, address: this.address };
    mkdir(join(this.dir, "grants"));
    writeAtomic(join(this.dir, "grants", `${id}.json`), seal(secret, `grant:${id}`, JSON.stringify(g)));
    return { id, token: `cashtin_agent_${id}_${secret.toString("hex")}` };
  }
  async removeAgent(name: string): Promise<string> {
    let id = "";
    await this.changePolicy((p) => {
      id = Object.keys(p.agents).find((k) => p.agents[k].name === name || k === name) ?? "";
      if (!id) throw new Error(`No agent "${name}".`);
      delete p.agents[id];
    });
    rmSync(join(this.dir, "grants", `${id}.json`), { force: true });
    return id;
  }

  // ----- backup -----

  /** One encrypted file with the payment key, the rules and the records. Agent grants stay behind: they are made again. */
  backup(path: string, passphrase: string, backupPassphrase: string) {
    if (existsSync(path)) throw new Error(`${path} already exists. Choose another name.`);
    const kdf = newKdf();
    const body = { madeAt: new Date().toISOString(), address: this.address, payment: unlockPass(passphrase), policy: this.policy(), guard: this.guard.read(), history: this.historyById().unreadable ? [] : this.history.read() };
    writeAtomic(path, JSON.stringify({ format: "cashtin-wallet-backup", version: 1, address: this.address, madeAt: body.madeAt, kdf, data: seal(derive(backupPassphrase, kdf), "backup", JSON.stringify(body)) }) + "\n");
    return readBackup(path, backupPassphrase);
  }

  // ----- build (init, upgrade, restore) -----

  /** Builds a complete vault in a new folder. The caller renames it into place. */
  static build(dir: string, passphrase: string, payment: Hex, policy: Policy, guard: Guard[], history: History[], data = randomBytes(32)): Vault {
    rmSync(dir, { recursive: true, force: true });
    mkdir(dir);
    const o = newOwnerKey(), kdf = newKdf(), address = privateKeyToAccount(payment).address;
    const keys: Keys = { version: 2, address, kdf, owner: seal(derive(passphrase, kdf), "keys", JSON.stringify({ data: data.toString("hex"), ownerSecret: o.secret } satisfies Secrets)), ownerPub: o.pub };
    writeAtomic(join(dir, "keys.json"), JSON.stringify(keys, null, 2));
    const v = Vault.at(dir, passphrase, () => payment);
    v.savePolicy(policy);
    v.guard.write(guard);
    v.history.write(history);
    v.requests.write([]);
    return v;
  }

  /** A new passphrase for both files. The keys stay the same. */
  static async changePassphrase(old: string, next: string) {
    const v = await Vault.open(old), payment = unlockPass(old);
    await withLock(() => {
      const kdf = newKdf(), keys = JSON.parse(readFileSync(join(v.dir, "keys.json"), "utf8")) as Keys;
      const pass = sealPass(payment, v.address, next);
      writeAtomic(join(v.dir, "keys.json"), JSON.stringify({ ...keys, kdf, owner: seal(derive(next, kdf), "keys", JSON.stringify({ data: v.data.toString("hex"), ownerSecret: v.ownerSecret! } satisfies Secrets)) }, null, 2));
      writeAtomic(passFile(), pass);
    });
  }

  clearHistory = () => withLock(() => this.history.write([]));
  sealFile = (name: string, data: Buffer) => writeAtomic(join(this.dir, name), seal(this.data, name, data));
  openFile = (name: string) => open(this.data, name, readFileSync(join(this.dir, name), "utf8"));
}

const approvalText = (id: string, context: string, until: number) => `approve\n${id}\n${context}\n${until}`;

// ---------- freeze ----------

export const isFrozen = () => existsSync(frozenFile());
/** Anyone who can run the wallet may freeze it; that only makes things safer. */
export function freeze(why = "by the owner") {
  mkdir(home());
  writeAtomic(frozenFile(), JSON.stringify({ at: new Date().toISOString(), why }) + "\n");
}
export function unfreeze(v: Vault) {
  if (!v.isOwner) throw new PassError("owner_only", "Only the owner can lift a freeze, with the passphrase.");
  rmSync(frozenFile(), { force: true });
}

// ---------- the payment key ----------

export const hasPass = () => existsSync(passFile());

function sealPass(privateKey: Hex, address: string, passphrase: string): string {
  checkPassphrase(passphrase);
  const k = newKdf();
  // The layout of 0.1.0, so a restored or upgraded key file stays readable by every version.
  const b = Buffer.from(seal(derive(passphrase, k), "", Buffer.from(privateKey.slice(2), "hex")), "base64");
  return JSON.stringify({ version: 1, address, kdf: "scrypt", kdfparams: { n: k.n, r: k.r, p: k.p, salt: k.salt }, cipher: "aes-256-gcm", iv: b.subarray(0, 12).toString("hex"), tag: b.subarray(b.length - 16).toString("hex"), ciphertext: b.subarray(12, b.length - 16).toString("hex") }, null, 2);
}

export function checkPassphrase(p: string) {
  if (p.length < 8) throw new Error("Use a passphrase of at least 8 characters.");
}

export function passAddress(): string | null {
  if (!hasPass()) return null;
  try {
    return JSON.parse(readFileSync(passFile(), "utf8")).address ?? null;
  } catch {
    throw damaged("pass.json");
  }
}

export function unlockPass(passphrase: string): Hex {
  if (!hasPass()) throw new Error("No wallet yet. Run `cashtin-wallet init`.");
  let k: any;
  try {
    k = JSON.parse(readFileSync(passFile(), "utf8"));
    if (!k.kdfparams?.salt || !k.ciphertext) throw new Error();
  } catch {
    throw damaged("pass.json");
  }
  const sealed = Buffer.concat([Buffer.from(k.iv, "hex"), Buffer.from(k.ciphertext, "hex"), Buffer.from(k.tag, "hex")]).toString("base64");
  try {
    return `0x${open(derive(passphrase, { name: "scrypt", ...k.kdfparams }), "", sealed).toString("hex")}`;
  } catch {
    throw new PassError("wrong_passphrase", "Wrong passphrase.");
  }
}

/** Puts a finished folder in place of `vault`. A rename: it is there completely or not at all. */
function install(tmp: string) {
  renameSync(tmp, vaultDir());
}

export async function createWallet(passphrase: string, force: boolean): Promise<string> {
  checkPassphrase(passphrase);
  return withLock(() => {
    if (hasPass() || existsSync(vaultDir())) {
      if (!force) throw new Error("A wallet already exists.");
      // Nothing is deleted: the old key may still hold funds.
      const aside = join(home(), `replaced-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      mkdir(aside);
      for (const f of ["pass.json", "vault", "caps.json", "ledger.jsonl"]) if (existsSync(join(home(), f))) renameSync(join(home(), f), join(aside, f));
    }
    const key = generatePrivateKey(), address = privateKeyToAccount(key).address;
    Vault.build(join(home(), "vault.new"), passphrase, key, newPolicy(), [], []);
    writeAtomic(passFile(), sealPass(key, address, passphrase));
    install(join(home(), "vault.new"));
    writeTripwire();
    return address;
  });
}

// ---------- upgrade from 0.1.x ----------

type OldLine = { id: string; time: string; host: string; url: string; amount: string; payTo: string; status: string; proof?: string; request?: string; answered?: boolean; validBefore?: string; httpStatus?: number; tx?: string | null; receipt?: string | null };

/**
 * 0.1.x kept caps.json and a readable ledger.jsonl with full URLs. The new vault is built next to them, read back and
 * compared, and only then renamed into place. The old limits stay exactly as they were, the host limit included.
 */
function upgrade(payment: Hex, passphrase: string) {
  const policy = newPolicy();
  if (existsSync(oldCaps())) {
    let c: any;
    try {
      c = JSON.parse(readFileSync(oldCaps(), "utf8"));
      if (!c || typeof c !== "object") throw new Error();
    } catch {
      throw new PassError("upgrade_stopped", `${oldCaps()} can't be read, so your old limits are unknown. Nothing was changed. Fix the file, then run the command again.`);
    }
    if (c.network !== undefined && c.network !== ROBINHOOD) throw damaged("vault");
    // What 0.1.x did with a missing value, and no wider than that.
    policy.perCall = String(c.perCall ?? "0.05");
    policy.perDay = String(c.perDay ?? "5.00");
    policy.perMerchant = policy.perRecipient = policy.perTill = String(c.perMerchant ?? "1.00");
    policy.allow = Array.isArray(c.allow) ? c.allow.map((h: unknown) => String(h).toLowerCase()) : ["*"];
    try {
      checkPolicy(policy);
    } catch (e: any) {
      throw new PassError("upgrade_stopped", `${oldCaps()} has a limit the wallet can't read: ${e.message} Nothing was changed.`);
    }
  } else policy.allow = ["*"];

  const raw = existsSync(oldLedger()) ? readFileSync(oldLedger(), "utf8") : "";
  const lines = raw.split("\n"), old: OldLine[] = [];
  let torn = "";
  lines.forEach((l, i) => {
    if (!l.trim()) return;
    try {
      const x = JSON.parse(l);
      if (typeof x?.id !== "string" || Number.isNaN(Date.parse(x.time))) throw new Error();
      parseUsdg(x.amount);
      old.push(x);
    } catch {
      if (i === lines.length - 1) torn = l;
      else throw new PassError("ledger_damaged", `Line ${i + 1} of ${oldLedger()} can't be read. It may be a payment, so the wallet stops instead of forgetting it. Nothing was changed or signed. Repair or remove that line yourself, then run the command again.`);
    }
  });
  const data = randomBytes(32), h = (label: string, v: string) => mac(data, label, v);
  const guard: Guard[] = [], history: History[] = [];
  for (const l of old) {
    let u: URL | null = null;
    try {
      u = new URL(l.url);
    } catch {
      /* the host is enough */
    }
    const place = u ? placeOf(u) : l.host, at = Date.parse(l.time);
    guard.push({
      id: l.id, at, amount: parseUsdg(l.amount).toString(), network: ROBINHOOD, payTo: l.payTo, host: h("host", l.host), till: h("till", place), ...(u ? { offer: h("offer", u.origin + u.pathname) } : {}),
      agent: MAIN, status: (l.status === "paid" ? "unconfirmed" : l.status) as Status, ...(l.proof === "chain" ? { proof: "chain" as const } : {}), ...(l.request ? { request: h("request", l.request) } : {}), ...(l.answered !== undefined ? { answered: l.answered } : {}),
      ...(l.validBefore && /^\d+$/.test(l.validBefore) ? { validBefore: Number(l.validBefore) } : {}),
    });
    history.push({ id: l.id, at, place, agent: MAIN, ...(l.httpStatus ? { http: l.httpStatus } : {}), ...(l.tx ? { tx: l.tx } : {}), ...(l.receipt ? { receipt: l.receipt } : {}) });
  }
  if (torn) {
    // A line cut off while it was written. Its payment may have been sent, so its amount (or the largest one allowed) stays reserved.
    const amount = /"amount":"(\d+(?:\.\d{1,6})?)"/.exec(torn)?.[1] ?? policy.perCall;
    guard.push({ id: `hold:${randomBytes(6).toString("hex")}`, at: Date.now(), amount: parseUsdg(amount).toString(), network: ROBINHOOD, payTo: "", agent: MAIN, status: "unconfirmed", until: Date.now() + DAY_MS });
  }

  const tmp = join(home(), "vault.new");
  const v = Vault.build(tmp, passphrase, payment, policy, guard, history, data);
  v.sealFile("ledger-0.1.sealed", Buffer.from(raw));
  const check = Vault.at(tmp, passphrase, () => payment), total = (l: Guard[]) => merge(l).reduce((s, p) => s + BigInt(p.amount) * (p.status === "released" ? 0n : 1n), 0n);
  if (total(check.guard.read()) !== total(guard) || check.openFile("ledger-0.1.sealed").toString() !== raw || JSON.stringify(check.policy()) !== JSON.stringify(policy)) throw new PassError("upgrade_stopped", "The new vault didn't match the old files. Nothing was changed.");
  install(tmp);
  sealOldFiles(Vault.at(vaultDir(), passphrase, () => payment));
  process.stderr.write(`Upgraded to the encrypted vault: ${merge(guard).length} payments, limits unchanged. The old readable ledger was removed after its encrypted copy was checked.\n`);
}

/** Last step of the upgrade: the readable files go, after the encrypted copy has been compared with them. */
function sealOldFiles(v: Vault) {
  writeTripwire();
  if (!existsSync(oldLedger())) return;
  const raw = readFileSync(oldLedger());
  let copy: Buffer | null = null;
  try {
    copy = v.openFile("ledger-0.1.sealed");
  } catch {
    /* compared below */
  }
  if (!copy || !copy.equals(raw)) throw new PassError("old_version_used", `${oldLedger()} has payments the vault doesn't know. An older wallet version was used after the upgrade. Nothing was signed. Move that file away to go on; its payments then don't count.`);
  rmSync(oldLedger());
}

/** An older version that is started again would see no ledger and a full budget. This makes it refuse instead. */
function writeTripwire() {
  writeAtomic(oldCaps(), JSON.stringify({ perCall: "0", perDay: "0", perMerchant: "0", allow: [], network: "moved to vault/, use cashtin-wallet 0.2 or newer" }, null, 2) + "\n");
}

// ---------- restore and repair ----------

export type Backup = { madeAt: string; address: string; payments: number; last: string | null };
type BackupBody = { madeAt: string; address: string; payment: Hex; policy: Policy; guard: Guard[]; history: History[] };

function openBackup(path: string, passphrase: string): BackupBody {
  let f: any;
  try {
    f = JSON.parse(readFileSync(path, "utf8"));
    if (f.format !== "cashtin-wallet-backup") throw new Error();
  } catch {
    throw new PassError("bad_backup", `${path} is not a readable wallet backup.`);
  }
  let body: BackupBody;
  try {
    body = JSON.parse(open(derive(passphrase, f.kdf), "backup", f.data).toString());
  } catch {
    throw new PassError("bad_backup", "Wrong passphrase for this backup, or the file is damaged.");
  }
  checkPolicy(body.policy);
  if (privateKeyToAccount(body.payment).address !== body.address) throw new PassError("bad_backup", "The key in this backup doesn't belong to its address.");
  return body;
}

/** Opens the whole file and says what is in it, without the key. */
export function readBackup(path: string, passphrase: string): Backup {
  const b = openBackup(path, passphrase), p = merge(b.guard).filter((x) => x.until === undefined);
  return { madeAt: b.madeAt, address: b.address, payments: p.length, last: p.length ? new Date(Math.max(...p.map((x) => x.at))).toISOString() : null };
}

/** Only into an empty folder. The wallet comes back frozen, with the 24-hour budget held: payments after the backup are unknown. */
export async function restore(path: string, backupPassphrase: string, passphrase: string): Promise<Backup> {
  checkPassphrase(passphrase);
  const b = openBackup(path, backupPassphrase);
  return withLock(() => {
    if (hasPass() || existsSync(vaultDir())) throw new Error(`There is already a wallet in ${home()}. Set CASHTIN_HOME to an empty folder.`);
    const tmp = join(home(), "vault.new");
    const v = Vault.build(tmp, passphrase, b.payment, { ...b.policy, agents: {} }, b.guard, b.history);
    v.holdRest();
    freeze("after a restore");
    writeAtomic(passFile(), sealPass(b.payment, b.address, passphrase));
    install(tmp);
    writeTripwire();
    return readBackup(path, backupPassphrase);
  });
}

/** Shows what is left of a damaged vault. With `apply`, keeps it, holds the 24-hour budget and freezes the wallet. */
export async function repair(passphrase: string, apply: boolean) {
  const payment = unlockPass(passphrase), v = Vault.at(vaultDir(), passphrase, () => payment);
  const broken: string[] = [];
  const read = <T extends object>(name: string, log: { read: () => T[]; salvage: () => T[] }) => {
    try {
      return log.read();
    } catch {
      broken.push(name);
      return log.salvage();
    }
  };
  const guard = read("guard.log", v.guard).filter((g) => g.id), history = read("history.log", v.history);
  read("requests.log", v.requests);
  let policy: Policy | null = null;
  try {
    policy = v.policy();
  } catch {
    broken.push("policy");
  }
  const known = merge(guard).filter((p) => p.at && p.amount && p.payTo !== undefined && p.network && p.status);
  if (apply && broken.length)
    await withLock(() => {
      freeze("after a repair");
      const ids = new Set(known.map((p) => p.id)), tmp = join(home(), "vault.new"), aside = join(home(), `damaged-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      // Without a readable policy the wallet goes back to the strict rules of a new one, never to wider ones.
      const n = Vault.build(tmp, passphrase, payment, policy ? { ...policy, agents: {} } : newPolicy(), guard.filter((g) => ids.has(g.id)), history, (v as any).data);
      n.holdRest();
      renameSync(vaultDir(), aside);
      install(tmp);
    });
  return { damaged: broken, paymentsReadable: known.length, policyReadable: !!policy, applied: apply && broken.length > 0 };
}

