// The two payment rails of this release: USDG on Robinhood Chain (always on) and USDC on Base (the owner turns it on).
// Checked against both contracts on 20 Dec 2026: decimals, names and the signing domain (app/test/check-rails.mjs).
import type { Claim, Evidence, Rpc } from "./evidence.js";
export { formatUsdg, parseUsdg } from "./money.js";

export type Rail = { network: string; chainId: number; label: string; symbol: string; asset: `0x${string}`; domain: { name: string; version: string }; explorerTx: string; rpcs: () => string[] };

// The network's own node first, then public stand-ins that take over while it can't be read. An owner who sets the
// variable (one address, or several with commas) decides alone: nobody else is asked then.
const nodes = (own: string | undefined, ...builtIn: string[]) => { const set = [...new Set((own ?? "").split(",").map((u) => u.trim()).filter(Boolean))]; return set.length ? set : builtIn; };

export const RAILS: Record<string, Rail> = {
  "eip155:4663": {
    network: "eip155:4663", chainId: 4663, label: "Robinhood Chain", symbol: "USDG", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    domain: { name: "Global Dollar", version: "1" }, explorerTx: "https://robinhoodchain.blockscout.com/tx/",
    rpcs: () => nodes(process.env.CASHTIN_RPC_URL, "https://rpc.mainnet.chain.robinhood.com", "https://robinhood.rpc.pinax.network", "https://robinhood-mainnet.drpc.org"),
  },
  "eip155:8453": {
    network: "eip155:8453", chainId: 8453, label: "Base", symbol: "USDC", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    domain: { name: "USD Coin", version: "2" }, explorerTx: "https://basescan.org/tx/",
    rpcs: () => nodes(process.env.CASHTIN_BASE_RPC_URL, "https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org"),
  },
};
export const ROBINHOOD = "eip155:4663";
export const BASE = "eip155:8453";
export const railOf = (network: string): Rail | undefined => RAILS[String(network).toLowerCase()];
export const networkId = (v: string): string | undefined => ({ robinhood: ROBINHOOD, base: BASE })[v.toLowerCase()] ?? railOf(v)?.network;

export const LANES_API = process.env.CASHTIN_LANES_URL || "https://cashtin.app/api/lanes";

/** Plain JSON-RPC. Errors never carry the node's URL, which can hold an API key. */
const rpcAt = (url: string, timeoutMs: number): Rpc => async (method, params) => {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
  const j: any = await res?.json().catch(() => null);
  if (!res?.ok || !j || j.error || !("result" in j)) throw new Error(`rpc ${method} failed`);
  return j.result;
};

// A node that just failed goes to the back of the line for a minute, so a blocked one doesn't slow every call.
const REST_MS = 60_000;
const resting = new Map<string, number>();
function inOrder(network: string): { url: string; first: boolean }[] {
  const all = (railOf(network)?.rpcs() ?? []).map((url, i) => ({ url, first: i === 0 })), now = Date.now();
  const rests = (n: { url: string }) => (resting.get(n.url) ?? 0) > now;
  return [...all.filter((n) => !rests(n)), ...all.filter(rests)];
}

/**
 * One question about one payment, put to the nodes in turn until one can be read. "Never paid" gives budget back,
 * so it needs the first node of the list, or two stand-ins that agree. Everything else keeps the amount counted.
 */
export async function askChain(check: (rpc: Rpc, c: Claim) => Promise<Evidence>, c: Claim, timeoutMs: number): Promise<Evidence> {
  let unsure = false;
  for (const { url, first } of inOrder(c.network)) {
    const e = await check(rpcAt(url, timeoutMs), c);
    if (e.kind === "unreadable") { resting.set(url, Date.now() + REST_MS); continue; }
    resting.delete(url);
    if (e.kind === "never" && !first && !unsure) { unsure = true; continue; }
    return e;
  }
  return unsure ? { kind: "open", reason: "not_used_yet" } : { kind: "unreadable", reason: "no node answered" };
}

export async function balanceOf(network: string, address: string): Promise<bigint> {
  const rail = railOf(network)!;
  for (const { url } of inOrder(network)) {
    const rpc = rpcAt(url, 20_000);
    const r = await rpc("eth_chainId", []).then((id) => (Number(id) === rail.chainId ? rpc("eth_call", [{ to: rail.asset, data: "0x70a08231" + address.slice(2).toLowerCase().padStart(64, "0") }, "latest"]) : null)).catch(() => null);
    if (typeof r === "string" && /^0x[0-9a-fA-F]{1,64}$/.test(r)) return BigInt(r);
    resting.set(url, Date.now() + REST_MS);
  }
  throw new Error("no balance in any answer");
}
