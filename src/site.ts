// The owner's private slips on a Cashtin site, and who may see proof of them. The wallet proves who it is with a
// message it writes itself: the site only supplies a one-time nonce, checked for shape, so it can't get its own
// words signed. The MCP server has no such tool, because an agent has no business in the owner's history.
import type { PrivateKeyAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";

export const SITE = process.env.CASHTIN_SITE || "https://cashtin.app";
const PURPOSES = {
  read: { path: "/api/receipts", statement: "Read my Cashtin slips for 10 minutes. This signature can't pay, approve or change anything." },
  share: { path: "/api/shares", statement: "Choose who can see proof of my Cashtin slips, for 10 minutes. This signature can't pay or move money." },
} as const;
const CHAIN_ID = 4663;

function siteOf(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`"${raw}" is not a slip id or link.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) throw new Error("Slips are only read over https://.");
  return u;
}

async function ask(url: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res) throw new Error(`${new URL(url).host} did not answer.`);
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** A slip id or link, as site and id. */
export function slipAt(slip: string | undefined, site: string | undefined): { origin: string; host: string; id?: string } {
  const bare = slip && /^[0-9a-f]{24}$/.test(slip);
  const u = siteOf(slip && !bare ? slip : (site ?? SITE));
  const id = bare ? slip : u.pathname.match(/^\/r\/([0-9a-f]{24})$/)?.[1];
  if (slip && !id) throw new Error("That link has no slip id. It looks like https://cashtin.app/r/<24 hex characters>.");
  return { origin: u.origin, host: u.host, id };
}

/** Signs in for one purpose and returns a function that makes requests with that permission. */
export async function signIn(account: PrivateKeyAccount, at: { origin: string; host: string }, purpose: keyof typeof PURPOSES) {
  const post = (path: string, body: unknown) => ask(at.origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const n = await post("/api/auth/nonce", { address: account.address, purpose });
  if (n.status === 429) throw new Error("Too many requests. Wait a few minutes.");
  if (n.status !== 200 || typeof n.body?.nonce !== "string" || !/^[a-zA-Z0-9]{8,128}$/.test(n.body.nonce)) throw new Error(`${at.host} did not offer a valid sign-in. Nothing was signed.`);
  const now = Date.now(), p = PURPOSES[purpose];
  const message = createSiweMessage({ domain: at.host, address: account.address, statement: p.statement, uri: at.origin + p.path, version: "1", chainId: CHAIN_ID, nonce: n.body.nonce, issuedAt: new Date(now), expirationTime: new Date(now + 600_000) });
  const v = await post("/api/auth/verify", { message, signature: await account.signMessage({ message }) });
  if (v.status !== 200 || typeof v.body?.token !== "string") throw new Error(`${at.host} did not accept the proof${v.body?.error ? ` (${String(v.body.error).slice(0, 60)})` : ""}.`);
  return async (method: string, path: string, body?: unknown) => {
    const r = await ask(at.origin + path, { method, headers: { authorization: `Bearer ${v.body.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (r.status === 404) throw new Error(`No slip with this id for ${account.address}.`);
    if (r.status < 200 || r.status > 299) throw new Error(r.body?.message ? String(r.body.message).slice(0, 200) : `${at.host} answered ${r.status}.`);
    return r.body;
  };
}

export async function readSlips(account: PrivateKeyAccount, q: { slip?: string; site?: string; as?: "payer" | "merchant" }): Promise<unknown> {
  const at = slipAt(q.slip, q.site);
  return (await signIn(account, at, "read"))("GET", `/api/receipts${at.id ? `/${at.id}` : q.as === "merchant" ? "?as=merchant" : ""}`);
}
