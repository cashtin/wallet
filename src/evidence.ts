// What the chain says about one signed payment (EIP-3009 transferWithAuthorization). This is the only
// place that may call a payment settled. A slip id, a 2xx answer, a facilitator's "success", a broadcast
// hash and a used authorization are all claims; proof is one successful transaction in which the token
// contract both used this payer's nonce and moved the exact amount to the exact recipient.
// The wallet has an identical copy (wallet/src/evidence.ts); test/wallet.test.mjs fails if they differ.

export type Claim = {
  network: string; // CAIP-2, e.g. eip155:4663
  asset: string;
  payer: string;
  payTo: string;
  amount: string; // integer, base units
  nonce: string | null; // null only for payments recorded before nonces were kept
  validBefore: number | null; // unix seconds
  since: number; // unix seconds, when the payment was signed or received
  tx?: string | null;
};

export type Evidence =
  | { kind: "transferred"; tx: string; nonce: string }
  /** Can never move: the chain's own clock passed validBefore unused, or the payer cancelled it. */
  | { kind: "never"; reason: "expired_unused" | "cancelled" }
  | { kind: "open"; reason: "not_used_yet" | "used_without_matching_transfer" | "no_matching_transfer" }
  | { kind: "unreadable"; reason: string };

/** One JSON-RPC call; throws when the node does not give a usable answer. */
export type Rpc = (method: string, params: unknown[]) => Promise<any>;

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
const AUTHORIZATION_CANCELED = "0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81";
const AUTHORIZATION_STATE = "0xe94a0102"; // authorizationState(address,bytes32)

// `rate` is blocks per second, to turn a time into a first guess of a block; Base made 5 on 20 Dec 2026. `span` is how
// many blocks one log query may cover: Robinhood Chain's public node refused more than 100,000 on 20 Dec 2026.
const LOGS: Record<string, { rate: number; span: number }> = { "eip155:4663": { rate: 12, span: 90_000 }, "eip155:8453": { rate: 6, span: 9_000 } };
const MAX_WINDOWS = 6;

const word = (v: string) => "0x" + v.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const hex = (n: number) => "0x" + Math.max(0, Math.floor(n)).toString(16);
const isHash = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v);

type Log = { address: string; topics: string[]; data: string };

/** The payment's nonce when this transaction carries the claimed transfer, else null. */
function transferIn(receipt: any, c: Claim): string | null {
  if (receipt?.status !== "0x1" || !Array.isArray(receipt.logs)) return null;
  const logs = (receipt.logs as Log[]).filter((l) => l.address?.toLowerCase() === c.asset.toLowerCase());
  const used = logs.find((l) => l.topics[0] === AUTHORIZATION_USED && l.topics[1]?.toLowerCase() === word(c.payer) && (c.nonce === null || l.topics[2]?.toLowerCase() === c.nonce.toLowerCase()));
  const moved = logs.some(
    (l) => l.topics[0] === TRANSFER && l.topics[1]?.toLowerCase() === word(c.payer) && l.topics[2]?.toLowerCase() === word(c.payTo) && /^0x[0-9a-fA-F]{1,64}$/.test(l.data) && BigInt(l.data) === BigInt(c.amount),
  );
  return used && moved ? used.topics[2].toLowerCase() : null;
}

/** A block shortly before `target`, close enough that the next `span / 2` blocks contain it. */
async function blockBefore(rpc: Rpc, target: number, head: { number: number; time: number }, rate: number, span: number): Promise<number> {
  const timeOf = async (n: number) => {
    const time = Number((await rpc("eth_getBlockByNumber", [hex(n), false]))?.timestamp);
    if (!time) throw new Error("no block time");
    return time;
  };
  let back = Math.ceil((Math.max(0, head.time - target) + 60) * rate);
  let lo = Math.max(1, head.number - back), hi = head.number;
  // A network can speed up: step back until the block really is older than the target.
  while (lo > 1 && (await timeOf(lo)) >= target) {
    hi = lo;
    back *= 4;
    lo = Math.max(1, head.number - back);
  }
  while (hi - lo > span / 2) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await timeOf(mid)) < target) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Only the transaction, for a quick answer right after a settlement. */
export async function confirmTx(rpc: Rpc, c: Claim): Promise<Evidence> {
  if (!isHash(c.tx)) return { kind: "open", reason: "no_matching_transfer" };
  try {
    const nonce = transferIn(await rpc("eth_getTransactionReceipt", [c.tx]), c);
    return nonce ? { kind: "transferred", tx: c.tx.toLowerCase(), nonce } : { kind: "open", reason: "no_matching_transfer" };
  } catch (e) {
    return { kind: "unreadable", reason: String((e as Error)?.message ?? e).slice(0, 120) };
  }
}

/** The full check. Every doubt ends in "open" or "unreadable", so the caller keeps the funds reserved. */
export async function lookup(rpc: Rpc, c: Claim): Promise<Evidence> {
  try {
    // An RPC on another chain would show every nonce as unused.
    const chainId = Number(await rpc("eth_chainId", []));
    if (chainId !== Number(c.network.split(":")[1])) return { kind: "unreadable", reason: `the RPC is on chain ${chainId}` };
    const quick = await confirmTx(rpc, c);
    if (quick.kind !== "open" || c.nonce === null) return quick;

    const head = await rpc("eth_getBlockByNumber", ["latest", false]);
    const number = Number(head?.number), time = Number(head?.timestamp);
    if (!Number.isFinite(number) || !Number.isFinite(time) || !time) return { kind: "unreadable", reason: "no latest block" };
    const state = await rpc("eth_call", [{ to: c.asset, data: AUTHORIZATION_STATE + word(c.payer).slice(2) + word(c.nonce).slice(2) }, hex(number)]);
    if (!isHash(state)) return { kind: "unreadable", reason: "no authorization state" };
    // State and time come from the same block: unused at or after validBefore means unused for good.
    if (BigInt(state) === 0n) return c.validBefore !== null && time >= c.validBefore ? { kind: "never", reason: "expired_unused" } : { kind: "open", reason: "not_used_yet" };

    const { rate, span } = LOGS[c.network] ?? { rate: 12, span: 9_000 };
    const logs: any[] = [];
    let from = await blockBefore(rpc, c.since - 120, { number, time }, rate, span);
    for (let i = 0; i < MAX_WINDOWS && from <= number && !logs.length; i++, from += span + 1) {
      const got = await rpc("eth_getLogs", [{ address: c.asset, fromBlock: hex(from), toBlock: hex(Math.min(number, from + span)), topics: [[AUTHORIZATION_USED, AUTHORIZATION_CANCELED], word(c.payer), c.nonce.toLowerCase()] }]);
      if (Array.isArray(got)) logs.push(...got);
    }
    for (const l of logs) {
      if (!isHash(l?.transactionHash)) continue;
      const receipt = await rpc("eth_getTransactionReceipt", [l.transactionHash]);
      const nonce = transferIn(receipt, c);
      if (nonce) return { kind: "transferred", tx: l.transactionHash.toLowerCase(), nonce };
      const cancelled = receipt?.status === "0x1" && (receipt.logs as Log[]).some((x) => x.address?.toLowerCase() === c.asset.toLowerCase() && x.topics[0] === AUTHORIZATION_CANCELED && x.topics[1]?.toLowerCase() === word(c.payer) && x.topics[2]?.toLowerCase() === c.nonce!.toLowerCase());
      if (cancelled) return { kind: "never", reason: "cancelled" };
    }
    return { kind: "open", reason: "used_without_matching_transfer" };
  } catch (e) {
    return { kind: "unreadable", reason: String((e as Error)?.message ?? e).slice(0, 120) };
  }
}
