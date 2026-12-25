// The wallet: balance, the x402 v2 payment flow (with the cap check before signing) and spend summaries.
import { createHash } from "node:crypto";
import { isAddress, type Hex } from "viem";
import { balanceOf, LANES_API, railOf, askChain, type Rail } from "./chain.js";
import { confirmTx, lookup, type Claim } from "./evidence.js";
import { formatUsdg, parseUsdg } from "./money.js";
import { budget, checkLimits, checkState, DAY_MS, MAIN, needsApproval, PassError, placeOf, type Quote } from "./policy.js";
import { isFinal, isFrozen, Vault, withLock, type Guard, type Payment, type Status } from "./vault.js";

const MAX_VALIDITY_SECONDS = 300;
export const BODY_LIMIT = 20_000;

const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const b64encode = (s: string) => Buffer.from(s, "utf8").toString("base64");
const b64decode = (s: string) => Buffer.from(s, "base64").toString("utf8");

// Serialize limit check + sign + record, so two parallel calls cannot both pass the same remaining budget:
// the queue inside this process, the lock between processes.
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const go = () => withLock(fn);
  const run = queue.then(go, go);
  queue = run.catch(() => undefined);
  return run;
}

/** Only https, except plain http to this machine (local testing). */
export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PassError("bad_url", `Not a URL: ${raw}`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new PassError("bad_url", "Only https:// URLs can be called (http:// only for localhost).");
  return u;
}

type Requirement = { scheme: string; network: string; amount: string; asset: string; payTo: string; maxTimeoutSeconds?: number; extra?: any; [k: string]: unknown };

const MAX_HEADER_BYTES = 16_384;
const MAX_ACCEPTS = 32;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Decodes a base64 JSON object, or returns null. Rejects anything that is not strict base64 or not an object. */
function decodeJsonHeader(h: string): Record<string, unknown> | null {
  const t = h.trim();
  if (!t || t.length > MAX_HEADER_BYTES || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) return null;
  try {
    const v = JSON.parse(b64decode(t));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Reads the 402: PAYMENT-REQUIRED header first, then the JSON body. A malformed header is not trusted:
 * the wallet falls back to the body, and refuses (signing nothing) when neither holds a valid x402 v2 offer.
 */
async function readPaymentRequired(res: Response): Promise<{ resource: any; accepts: Requirement[] }> {
  const h = res.headers.get("payment-required");
  let body: any = h ? decodeJsonHeader(h) : null;
  const headerBad = h !== null && !body;
  if (!body) {
    const j = await res.json().catch(() => null);
    body = j && typeof j === "object" && !Array.isArray(j) ? j : null;
  }
  const nothing = "Nothing was signed.";
  if (!body || !Array.isArray(body.accepts)) {
    throw new PassError("not_x402", headerBad ? `The service sent a malformed PAYMENT-REQUIRED header and no usable x402 body. ${nothing}` : `The service answered 402 without x402 payment details. ${nothing}`);
  }
  if (body.x402Version !== undefined && body.x402Version !== 2) {
    throw new PassError("unsupported_payment", `The service speaks x402 version ${String(body.x402Version).slice(0, 20)}. The wallet pays x402 version 2 only. ${nothing}`);
  }
  if (body.accepts.length === 0 || body.accepts.length > MAX_ACCEPTS) {
    throw new PassError("not_x402", `The service offered ${body.accepts.length} payment options (the wallet reads 1 to ${MAX_ACCEPTS}). ${nothing}`);
  }
  const accepts = body.accepts.filter((a: unknown) => a && typeof a === "object" && !Array.isArray(a)) as Requirement[];
  const resource = body.resource && typeof body.resource === "object" && !Array.isArray(body.resource) ? body.resource : null;
  return { resource, accepts };
}

/**
 * The rail of an offer the wallet can sign: x402 "exact" with the known token contract of that network. Contract and
 * chain id decide, not the names a service uses. A signing domain that differs from the token's own is refused.
 */
function railFor(r: Requirement): Rail | null {
  const rail = railOf(String(r?.network));
  const ok =
    rail !== undefined &&
    r.scheme === "exact" &&
    String(r.asset ?? "").toLowerCase() === rail.asset.toLowerCase() &&
    (r.extra?.name === undefined || r.extra.name === rail.domain.name) &&
    (r.extra?.version === undefined || String(r.extra.version) === rail.domain.version) &&
    (r.extra?.assetTransferMethod === undefined || r.extra.assetTransferMethod === "eip3009") &&
    /^\d{1,30}$/.test(String(r.amount)) &&
    BigInt(String(r.amount)) > 0n &&
    isAddress(String(r.payTo)) &&
    String(r.payTo).toLowerCase() !== ZERO_ADDRESS;
  return ok ? rail : null;
}

const randomNonce = (): Hex => ("0x" + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")) as Hex;

export type CallInput = { url: string; method?: string; body?: string; json?: unknown; headers?: Record<string, string>; maxPrice?: string };
export type CallResult = {
  status: number;
  contentType: string | null;
  body: string;
  truncated: boolean;
  /**
   * The payment signed for this call. Only "settled" means the money moved, read from the chain. "unconfirmed" is
   * not known yet; "rejected" and "not_charged" are what the merchant says. Until the chain has the last word, all
   * three stay counted toward the caps.
   */
  paid: null | { outcome: "settled" | "unconfirmed" | "rejected" | "not_charged"; note?: string; amount: string; asset: string; network: string; payTo: string; payer: string; settlement: any; receipt: string | null; tx: string | null };
};

async function readBody(res: Response): Promise<{ body: string; truncated: boolean; contentType: string | null }> {
  const contentType = res.headers.get("content-type");
  const buf = Buffer.from(await res.arrayBuffer());
  if (contentType && !/json|text|xml|javascript|csv|yaml|html/i.test(contentType)) return { body: `[binary ${contentType}, ${buf.length} bytes]`, truncated: false, contentType };
  const s = buf.toString("utf8");
  return s.length > BODY_LIMIT ? { body: s.slice(0, BODY_LIMIT), truncated: true, contentType } : { body: s, truncated: false, contentType };
}

export class Pass {
  constructor(readonly vault: Vault) {}
  static open = async (passphrase: string) => new Pass(await Vault.open(passphrase));
  static agent = (token: string) => new Pass(Vault.openAgent(token));
  get address() {
    return this.vault.address;
  }

  private refuse(r: { code: string; message: string } | null, place: string, amount?: bigint, network?: string) {
    if (!r) return;
    // The owner page lists refusals apart from spending. Place and reason only, never the path or query.
    this.vault.note({ at: Date.now(), place, agent: this.vault.agent, blocked: r.code, ...(amount !== undefined ? { amount: amount.toString(), network } : {}) });
    throw new PassError(r.code, r.message);
  }

  async call(input: CallInput): Promise<CallResult> {
    const u = checkUrl(input.url), v = this.vault, place = placeOf(u), hostName = u.host.toLowerCase();
    if (input.maxPrice !== undefined) parseUsdg(input.maxPrice);
    // Give back room for expired payments the chain says never moved. Best effort: on an RPC error they keep counting.
    await reconcile(v).catch((e) => {
      if (e instanceof PassError) throw e;
    });
    // Refuse before sending anything when the wallet is frozen, the agent has no permission, or the records are damaged.
    await locked(async () => {
      v.guard.read();
      this.refuse(checkState(v.policy(), v.agent, isFrozen()), place);
    });

    const method = (input.method ?? (input.body !== undefined || input.json !== undefined ? "POST" : "GET")).toUpperCase();
    const headers = new Headers();
    for (const [k, val] of Object.entries(input.headers ?? {})) {
      if (/^(payment-signature|x-payment)$/i.test(k)) continue;
      headers.set(k, String(val));
    }
    let body: string | undefined = input.body;
    if (input.json !== undefined) {
      body = JSON.stringify(input.json);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    }
    const init: RequestInit = { method, headers, body: method === "GET" || method === "HEAD" ? undefined : body, redirect: "manual", signal: AbortSignal.timeout(60_000) };

    const first = await fetch(u, init);
    if (first.status !== 402) return { status: first.status, ...(await readBody(first)), paid: null };

    const pr = await readPaymentRequired(first);
    const networks = v.policy().networks;
    const known = pr.accepts.flatMap((req) => {
      const rail = railFor(req);
      return rail ? [{ req, rail }] : [];
    });
    // Only networks the owner enabled, in the owner's order; on one network the lowest price. Never a switch by itself.
    const usable = known.filter((o) => networks.includes(o.rail.network)).sort((a, b) => networks.indexOf(a.rail.network) - networks.indexOf(b.rail.network) || (BigInt(a.req.amount) < BigInt(b.req.amount) ? -1 : 1));
    if (!usable.length) {
      const offered = [...new Set(pr.accepts.map((a) => `${a?.scheme ?? "?"} on ${a?.network ?? "?"} (${a?.asset ?? "?"})`))].join(", ").slice(0, 600);
      if (known.length) throw new PassError("network_not_allowed", `This service takes ${known.map((o) => `${o.rail.symbol} on ${o.rail.label}`).join(", ")}. The owner has not enabled that network. Nothing was signed.`);
      throw new PassError("unsupported_payment", `This service asks for ${offered || "nothing the wallet understands"}. The wallet pays the exact scheme in ${networks.map((n) => `${railOf(n)!.symbol} on ${railOf(n)!.label} (${n})`).join(" or ")}. Nothing was signed.`);
    }
    const { req, rail } = usable[0];
    const price = BigInt(req.amount), to = req.payTo as Hex;
    const resource = pr.resource ?? { url: u.toString() };
    const request = v.key("request", createHash("sha256").update(JSON.stringify([method, u.toString(), init.body ?? null])).digest("hex"));
    const quote: Quote = { hostName, placeName: place, host: v.key("host", hostName), till: v.key("till", place), offer: v.key("offer", u.origin + u.pathname), payTo: to, network: rail.network, amount: price, agent: v.agent, ...(input.maxPrice !== undefined ? { maxPrice: input.maxPrice } : {}) };

    const signed = await locked(async () => {
      const policy = v.policy(), entries = v.entries();
      this.refuse(checkState(policy, v.agent, isFrozen()) ?? checkLimits(policy, entries, quote), place, price, rail.network);
      // The same call was paid for and its outcome is unknown: a retry now could pay twice.
      // Payments from 0.1.3 and 0.1.4 have no request hash, so for those the same address is enough to wait.
      const open = v.payments().find((p) => (p.request ? p.request === request : p.offer === quote.offer) && !isFinal(p) && !p.answered && Date.now() - p.at <= DAY_MS && ["signed", "error", "unconfirmed"].includes(p.status));
      if (open) {
        const until = Math.max(0, Math.ceil((expiresAt(open) - Date.now()) / 1000));
        throw new PassError("payment_pending", `An earlier payment for this same call (${formatUsdg(BigInt(open.amount))} ${railOf(open.network)?.symbol ?? ""}, ${new Date(open.at).toISOString()}) has no known result yet. Nothing was signed. ${until ? `Its signature expires in ${until} s; after that the chain decides and the call can be repeated.` : "The wallet could not read its result from the chain yet; try again in a minute."}`);
      }
      const asks = needsApproval(policy, entries, quote);
      if (asks.length) {
        // Bound to this exact call: method, address, body, recipient, price, network, token and agent.
        const context = v.key("approval", JSON.stringify([request, to.toLowerCase(), price.toString(), rail.network, rail.asset, v.agent]));
        const yes = v.approvalFor(context);
        if (!yes) {
          const waiting = v.pendingRequests().find((x) => x.context === context && x.state === "waiting");
          const id = waiting?.id ?? randomNonce().slice(2, 8);
          if (!waiting) v.requests.append({ id, at: Date.now(), agent: v.agent, place, amount: price.toString(), network: rail.network, payTo: to, why: asks.map((a) => a.why), context });
          throw new PassError("approval_needed", `The owner has to approve this payment of ${formatUsdg(price)} ${rail.symbol} to ${place}: ${asks.map((a) => a.why).join("; ")}. Nothing was signed. Request ${id}: the owner answers with \`cashtin-wallet approve ${id}\` or on the owner page. Then repeat the same call within 10 minutes.`);
        }
        v.requests.append({ id: yes.id, used: true }); // before signing: one approval, one signature
      }
      const now = Math.floor(Date.now() / 1000);
      const validAfter = BigInt(now - 60);
      const validBefore = now + Math.max(1, Math.min(Number(req.maxTimeoutSeconds) || 60, MAX_VALIDITY_SECONDS));
      const nonce = randomNonce();
      const signature = await v.account().signTypedData({
        domain: { ...rail.domain, chainId: rail.chainId, verifyingContract: rail.asset },
        types: TYPES,
        primaryType: "TransferWithAuthorization",
        message: { from: this.address as Hex, to, value: price, validAfter, validBefore: BigInt(validBefore), nonce },
      });
      const authorization = { from: this.address, to, value: price.toString(), validAfter: validAfter.toString(), validBefore: String(validBefore), nonce };
      // Counted from here on: whoever holds this signature can settle it until validBefore.
      const at = Date.now();
      const line: Payment = { id: nonce, at, amount: price.toString(), network: rail.network, payTo: to, host: quote.host, till: quote.till, offer: quote.offer, request, agent: v.agent, status: "signed", validBefore };
      v.guard.append(line);
      v.note({ id: nonce, at, place, agent: v.agent });
      return { line, header: b64encode(JSON.stringify({ x402Version: 2, accepted: req, resource, payload: { signature, authorization } })) };
    });
    const record = (g: Partial<Guard>, h: object = {}) =>
      locked(async () => {
        v.guard.append({ id: signed.line.id, ...g });
        if (Object.keys(h).length) v.note({ id: signed.line.id, at: signed.line.at, ...h });
      });

    const paidHeaders = new Headers(headers);
    paidHeaders.set("PAYMENT-SIGNATURE", signed.header);
    let res: Response;
    try {
      res = await fetch(u, { ...init, headers: paidHeaders, signal: AbortSignal.timeout(120_000) });
    } catch (e: any) {
      await record({ status: "error" });
      throw new PassError("request_failed", `The paid request failed (${e?.message ?? e}). The signed payment (${formatUsdg(price)} ${rail.symbol}) may still settle. It counts toward your limits until the chain shows the result; don't repeat the call before that.`);
    }
    let settlement: any = null;
    const ph = res.headers.get("payment-response");
    if (ph) {
      try {
        settlement = JSON.parse(b64decode(ph));
      } catch {
        settlement = { raw: ph };
      }
    }
    const receipt = res.headers.get("cashtin-receipt");
    const tx = typeof settlement?.transaction === "string" ? settlement.transaction : null;
    // What the merchant says decides nothing about the money. A hash is looked up right away; otherwise reconcile() does it later.
    let status: Status = res.status === 402 ? "rejected" : res.headers.get("cashtin-charged") === "0" ? "not_charged" : "unconfirmed";
    const proof = tx ? await askChain(confirmTx, claimOf(signed.line, this.address, tx), 5_000) : null;
    if (proof?.kind === "transferred") status = "settled";
    await record({ status, answered: res.ok, ...(status === "settled" ? { proof: "chain" as const } : {}) }, { http: res.status, tx: /^0x[0-9a-fA-F]{64}$/.test(tx ?? "") ? tx : null, receipt: /^[\w-]{1,80}$/.test(receipt ?? "") ? receipt : null });
    const note = status !== "unconfirmed" ? undefined : proof?.kind === "unreadable" ? `${res.ok ? "The answer arrived, but this" : "This"} computer can't read ${rail.label} right now, so the payment isn't confirmed here. It counts toward the limits. Don't repeat the call; \`spend\` checks again.` : res.ok ? "The answer arrived; the chain has not shown the payment yet. It counts toward the limits. `spend` shows the result." : "The result of this payment is not known yet. Don't repeat the call until `spend` shows it as settled or released.";
    return {
      status: res.status,
      ...(await readBody(res)),
      paid: { outcome: status as "settled" | "unconfirmed" | "rejected" | "not_charged", ...(note ? { note } : {}), amount: formatUsdg(price), asset: rail.symbol, network: rail.network, payTo: req.payTo, payer: this.address, settlement, receipt, tx },
    };
  }
}

const claimOf = (p: Payment, payer: string, tx?: string | null): Claim => ({
  network: p.network, asset: railOf(p.network)!.asset, payer, payTo: p.payTo, amount: p.amount, nonce: p.id,
  validBefore: p.validBefore ?? Math.ceil(expiresAt(p) / 1000), since: Math.floor(p.at / 1000), tx,
});

const RECONCILE_BATCH = 25;
/** After this, a payment the chain never explained is left to the owner (`needsReview` in the spend summary). */
export const REVIEW_AFTER_MS = 7 * DAY_MS;

/** When a payment's signature stops being valid. Lines written before 0.1.3 have no validBefore: assume the longest window. */
const expiresAt = (p: Payment): number => (p.validBefore ? p.validBefore * 1000 : p.at + (MAX_VALIDITY_SECONDS + 60) * 1000);

/**
 * Looks up every open payment on the chain (evidence.ts). Settled needs the exact transfer, released needs the
 * chain's own clock past validBefore with the signature unused, or a cancellation. Anything less, or a node that
 * can't be read, changes nothing: the payment stays counted. Returns the networks no node could be read for.
 */
export async function reconcile(v: Vault, now = Date.now()): Promise<string[]> {
  const names = v.historyById().by;
  const due = v
    .payments()
    .filter((p) => !isFinal(p) && p.until === undefined && /^0x[0-9a-fA-F]{64}$/.test(p.id) && now - p.at <= REVIEW_AFTER_MS)
    // A call still running, or one the merchant says it didn't take, has nothing new to tell before it expires.
    .filter((p) => !["signed", "rejected", "not_charged"].includes(p.status) || expiresAt(p) < now)
    .slice(-RECONCILE_BATCH);
  const results = await Promise.all(due.map(async (p) => ({ p, e: await askChain(lookup, claimOf(p, v.address, names.get(p.id)?.tx), 10_000) })));
  const closed = results.filter(({ e }) => e.kind === "transferred" || e.kind === "never");
  const unread = [...new Set(results.filter(({ e }) => e.kind === "unreadable").map(({ p }) => railOf(p.network)!.label))];
  if (!closed.length) return unread;
  await locked(async () => {
    for (const { p, e } of closed) {
      v.guard.append({ id: p.id, status: e.kind === "transferred" ? "settled" : "released", proof: "chain" });
      if (e.kind === "transferred") v.note({ id: p.id, at: p.at, tx: e.tx });
    }
  });
  return unread;
}

/** What happened and what is left. An agent's session sees its own payments only, and no totals of the others. */
export async function spendSummary(v: Vault, recent = 20) {
  const unread = await reconcile(v).catch((e): string[] => {
    if (e instanceof PassError) throw e;
    return [];
  });
  const policy = v.policy(), entries = v.entries(), h = v.historyById(), own = v.isOwner;
  const all = v.payments().filter((p) => p.until === undefined && (own || p.agent === v.agent));
  const open = all.filter((p) => !isFinal(p)), now = Date.now();
  const b = budget(policy, entries, own ? null : v.agent), rule = own ? undefined : policy.agents[v.agent];
  const byMerchant: Record<string, bigint> = {};
  for (const p of all) if (p.status !== "released" && now - p.at <= DAY_MS) { const at = h.by.get(p.id)?.place ?? "(history cleared)"; byMerchant[at] = (byMerchant[at] ?? 0n) + BigInt(p.amount); }
  const blocked = h.blocked.filter((x) => now - x.at <= DAY_MS && (own || x.agent === v.agent));
  const waiting = v.pendingRequests().filter((r) => r.state === "waiting" && (own || r.agent === v.agent));
  return {
    frozen: isFrozen(),
    limits: own ? { ...policy, agents: undefined } : { perCall: rule?.perCall ?? policy.perCall, perDay: rule?.perDay ?? policy.perDay, ...(rule?.total ? { total: rule.total } : {}), merchants: rule?.allow ?? policy.allow, networks: policy.networks, ...(rule?.expiresAt ? { expiresAt: new Date(rule.expiresAt).toISOString() } : {}) },
    // total = settled + reserved. Reserved is signed but not proven either way, so it stays off limits.
    last24h: { total: b.spent, settled: b.settled, reserved: b.reserved, payments: b.payments, byMerchant: Object.fromEntries(Object.entries(byMerchant).map(([k, x]) => [k, formatUsdg(x)])) },
    remaining24h: b.left,
    pending: open.length,
    // Open payments on these networks could not be checked just now. They stay counted.
    ...(unread.length ? { chainUnreadable: unread } : {}),
    needsReview: open.filter((p) => now - p.at > REVIEW_AFTER_MS).length,
    waitingForApproval: waiting.map((r) => ({ id: r.id, place: r.place, amount: formatUsdg(BigInt(r.amount!)), asset: railOf(r.network!)?.symbol, why: r.why })),
    refused24h: blocked.length,
    ...(h.unreadable ? { historyUnreadable: true } : {}),
    recent: all.slice().reverse().slice(0, recent).map((p) => view(v, policy, p, h.by.get(p.id))),
  };
}

export function view(v: Vault, policy: { agents: Record<string, { name: string }> }, p: Payment, h?: { place?: string; http?: number; tx?: string | null; receipt?: string | null }) {
  // A "settled" without proof never counts as one.
  const status = p.status === "settled" && !isFinal(p) ? "unconfirmed" : p.status;
  return { time: new Date(p.at).toISOString(), place: h?.place ?? null, amount: formatUsdg(BigInt(p.amount)), asset: railOf(p.network)?.symbol, network: p.network, payTo: p.payTo, status, ...(v.isOwner ? { agent: p.agent === MAIN ? MAIN : (policy.agents[p.agent]?.name ?? `removed (${p.agent})`) } : {}), ...(h?.http ? { httpStatus: h.http } : {}), ...(h?.tx ? { tx: h.tx } : {}), ...(h?.receipt ? { receipt: h.receipt } : {}) };
}

export async function balances(v: Vault) {
  return Promise.all(
    v.policy().networks.map(async (network) => {
      const rail = railOf(network)!;
      const balance = await balanceOf(network, v.address).then(formatUsdg, () => null);
      return { network, label: rail.label, asset: rail.symbol, balance, ...(balance === null ? { note: `This computer can't read ${rail.label} right now.` } : {}) };
    }),
  );
}

/** What the index says. Only a 402 from the shop itself, checked on the call, proves that the wallet can pay it. */
export async function searchLanes(q: string, limit = 20, networks: string[] = []) {
  const url = `${LANES_API}?q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(j?.lanes)) throw new PassError("lanes_unavailable", j?.message ?? `The shops index answered ${res.status}.`);
  return j.lanes.slice(0, limit).map((l: any) => {
    const names: string[] = Array.isArray(l.networks) ? l.networks : [], offers: any[] = Array.isArray(l.walletOffers) ? l.walletOffers : [];
    const mine = offers.filter((o) => networks.includes(String(o?.network)));
    return { url: l.url, name: l.name, priceUsd: l.priceUsd, networks: names, payers30d: l.payers30d, listedForThisWallet: mine.length > 0, offersForThisWallet: mine.map((o) => ({ network: o.network, asset: o.asset, price: o.price })), ...(l.testedOn ? { paymentTestedOn: l.testedOn } : {}) };
  });
}
