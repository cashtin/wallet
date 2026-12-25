// The spending rules. One pure function decides for the CLI, the MCP server, the owner page and the demo on the
// website (app/src/play imports this file), so all of them refuse the same payments for the same reason.
// Two kinds of rules:
//   hard   limits, networks, allow-lists, expiry, freeze. Nothing gets past them, also not an approval.
//   asks   a merchant off the list, a new recipient, a higher price, another network. The owner can approve one call.
// Limits are in units of the token. USDG and USDC count one to one; if one of them leaves a dollar, the limit
// still counts tokens, not dollars.
import { formatUsdg, parseUsdg } from "./money.js";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MAIN = "main";
export const ASKS = ["merchant", "recipient", "price", "network"] as const;
export type Ask = (typeof ASKS)[number];

export type AgentRule = {
  name: string;
  perCall?: string;
  perDay?: string;
  /** For one task: everything this agent may ever spend under this grant. */
  total?: string;
  /** Hosts, on top of the wallet's own list: a payment has to pass both. */
  allow?: string[];
  expiresAt?: number; // ms
};

export type Policy = {
  version: 2;
  perCall: string;
  perDay: string;
  perMerchant: string; // per host
  perRecipient: string; // per address that gets the money
  perTill: string; // per till on a host, e.g. cashtin.app/b/<id>
  perDayByNetwork: Record<string, string>;
  allow: string[];
  networks: string[];
  ask: Ask[];
  agents: Record<string, AgentRule>;
};
export const LIMIT_KEYS = ["perCall", "perDay", "perMerchant", "perRecipient", "perTill"] as const;

/** One signed payment as the rules see it. `host`, `till` and `offer` are only compared, so they can be keyed hashes. */
export type Entry = { at: number; amount: bigint; network: string; host: string; till: string; offer: string; payTo: string; agent: string; released: boolean; settled: boolean; until?: number };

export type Quote = { hostName: string; placeName: string; host: string; till: string; offer: string; payTo: string; network: string; amount: bigint; agent: string; maxPrice?: string };

export type Refusal = { code: string; message: string };

export class PassError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const NOTHING = "Nothing was signed.";

export function hostAllowed(host: string, allow: string[]): boolean {
  const h = host.toLowerCase();
  return allow.some((a) => a === "*" || a === h || (a.startsWith("*.") && h.endsWith(a.slice(1))));
}

/** "cashtin.app/b/ab12" for a till, else the host. Paths and queries of other sites are never kept. */
export function placeOf(u: URL): string {
  const till = /^\/b\/([A-Za-z0-9_-]{1,40})(?:\/|$)/.exec(u.pathname)?.[1];
  return u.host.toLowerCase() + (till ? `/b/${till}` : "");
}

/** Counts until it is released. A hold (`until`) counts until that moment instead of 24 hours. */
const inDay = (e: Entry, now: number) => !e.released && (e.until !== undefined ? now < e.until : now - e.at <= DAY_MS);
const sum = (list: Entry[]) => list.reduce((s, e) => s + e.amount, 0n);

/** The rules that can be checked before the service is contacted: freeze, expiry, revoked agent. */
export function checkState(p: Policy, agent: string, frozen: boolean, now = Date.now()): Refusal | null {
  if (frozen) return { code: "frozen", message: `The owner froze this wallet. ${NOTHING} Only the owner can lift it with \`cashtin-wallet unfreeze\`.` };
  if (agent === MAIN) return null;
  const rule = p.agents[agent];
  if (!rule) return { code: "agent_revoked", message: `This agent has no permission any more. ${NOTHING}` };
  if (rule.expiresAt !== undefined && now >= rule.expiresAt) return { code: "agent_expired", message: `This agent's permission ended ${new Date(rule.expiresAt).toISOString()}. ${NOTHING} The owner can renew it.` };
  return null;
}

/** Every hard limit. Returns the first reason to refuse, or null. */
export function checkLimits(p: Policy, entries: Entry[], q: Quote, now = Date.now()): Refusal | null {
  const price = formatUsdg(q.amount);
  // A named agent isn't told what the rest of the wallet spent.
  const own = q.agent === MAIN;
  const over = (code: string, what: string, spent: bigint, limit: string, shared = true): Refusal | null => {
    const cap = parseUsdg(limit), left = cap > spent ? cap - spent : 0n;
    if (spent + q.amount <= cap) return null;
    return { code, message: `Paying ${price} would go above ${what} of ${limit}. ${own || !shared ? `${formatUsdg(left)} is left. ` : ""}${NOTHING}` };
  };
  if (!p.networks.includes(q.network)) return { code: "network_not_allowed", message: `The owner has not enabled payments on ${q.network}. ${NOTHING}` };
  const rule = own ? undefined : p.agents[q.agent];
  if (rule?.allow && !hostAllowed(q.hostName, rule.allow)) return { code: "host_not_allowed", message: `${q.hostName} is not on this agent's list. ${NOTHING}` };
  for (const [limit, whose] of [[p.perCall, "the per-call limit"], [rule?.perCall, "this agent's per-call limit"]] as const)
    if (limit !== undefined && q.amount > parseUsdg(limit)) return { code: "over_per_call_cap", message: `The price ${price} is above ${whose} of ${limit}. ${NOTHING}` };
  if (q.maxPrice !== undefined && q.amount > parseUsdg(q.maxPrice)) return { code: "over_max_price", message: `The price ${price} is above the maxPrice of ${q.maxPrice} for this call. ${NOTHING}` };

  const day = entries.filter((e) => inDay(e, now));
  const byNetwork = p.perDayByNetwork[q.network];
  return (
    over("over_daily_cap", "the wallet's 24-hour limit", sum(day), p.perDay) ??
    (byNetwork !== undefined ? over("over_network_cap", `the 24-hour limit for ${q.network}`, sum(day.filter((e) => e.network === q.network)), byNetwork) : null) ??
    over("over_merchant_cap", `the 24-hour limit for ${q.hostName}`, sum(day.filter((e) => e.host === q.host)), p.perMerchant) ??
    over("over_till_cap", `the 24-hour limit for ${q.placeName}`, sum(day.filter((e) => e.till === q.till)), p.perTill) ??
    over("over_recipient_cap", `the 24-hour limit for the recipient ${q.payTo}`, sum(day.filter((e) => e.payTo.toLowerCase() === q.payTo.toLowerCase())), p.perRecipient) ??
    (rule?.perDay !== undefined ? over("over_agent_cap", "this agent's 24-hour limit", sum(day.filter((e) => e.agent === q.agent)), rule.perDay, false) : null) ??
    (rule?.total !== undefined ? over("over_task_budget", "this agent's total budget", sum(entries.filter((e) => e.agent === q.agent && !e.released)), rule.total, false) : null)
  );
}

/** What the owner has to approve for this call. Compared with what was paid at the same address before. */
export function needsApproval(p: Policy, entries: Entry[], q: Quote): { ask: Ask; why: string }[] {
  const out: { ask: Ask; why: string }[] = [];
  const add = (ask: Ask, why: string) => p.ask.includes(ask) && out.push({ ask, why });
  if (!hostAllowed(q.hostName, p.allow)) out.push({ ask: "merchant", why: `${q.hostName} is not on your list of merchants` });
  const before = entries.filter((e) => !e.released && e.offer && e.offer === q.offer);
  if (before.length) {
    if (!before.some((e) => e.payTo.toLowerCase() === q.payTo.toLowerCase())) add("recipient", "the money would go to another address than before");
    const top = before.reduce((m, e) => (e.amount > m ? e.amount : m), 0n);
    if (q.amount > top) add("price", `the price went up from ${formatUsdg(top)} to ${formatUsdg(q.amount)}`);
    if (!before.some((e) => e.network === q.network)) add("network", `earlier payments were not on ${q.network}`);
  }
  return out;
}

export type Budget = { spent: string; settled: string; reserved: string; left: string; payments: number };

/** Totals of the last 24 hours. reserved = signed but not proven either way, so it stays off limits. */
export function budget(p: Policy, entries: Entry[], agent: string | null, now = Date.now()): Budget {
  const mine = entries.filter((e) => inDay(e, now) && (agent === null || e.agent === agent));
  const rule = agent === null || agent === MAIN ? undefined : p.agents[agent];
  const spent = sum(mine), settled = sum(mine.filter((e) => e.settled));
  const lefts = [parseUsdg(rule?.perDay ?? p.perDay) - spent];
  if (rule?.total !== undefined) lefts.push(parseUsdg(rule.total) - sum(entries.filter((e) => e.agent === agent && !e.released)));
  const left = lefts.reduce((a, b) => (b < a ? b : a));
  return { spent: formatUsdg(spent), settled: formatUsdg(settled), reserved: formatUsdg(spent - settled), left: formatUsdg(left > 0n ? left : 0n), payments: mine.filter((e) => e.until === undefined).length };
}
