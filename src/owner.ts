// The owner page: `cashtin-wallet owner` serves it on 127.0.0.1 only, for the person with the passphrase.
// - The link holds a one-time key after the # (browsers don't send that part). It is exchanged for a cookie once.
// - Requests need that cookie, the exact Host and, for changes, the exact Origin, so other sites can't reach it.
// - There is no endpoint that signs something the page sends. Each action is a fixed one.
// - After 15 idle minutes the process ends, and the unlocked keys with it.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { railOf } from "./chain.js";
import { formatUsdg } from "./money.js";
import { dropToken } from "./credentials.js";
import { OWNER_PAGE } from "./owner-page.js";
import { DAY_MS, PassError } from "./policy.js";
import { balances, spendSummary } from "./pass.js";
import { signIn, SITE, slipAt } from "./site.js";
import { freeze, isFinal, isFrozen, unfreeze, Vault } from "./vault.js";

const IDLE_MS = Number(process.env.CASHTIN_OWNER_IDLE_MS) || 15 * 60_000;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function state(v: Vault) {
  const s = await spendSummary(v, 50), p = v.policy(), all = v.payments().filter((x) => x.until === undefined), now = Date.now();
  const sum = (l: { amount: string }[]) => l.reduce((t, x) => t + BigInt(x.amount), 0n);
  const money = (await balances(v)).map((b) => {
    const mine = all.filter((x) => x.network === b.network), reserved = sum(mine.filter((x) => !isFinal(x))), settled = sum(mine.filter((x) => x.status === "settled" && isFinal(x) && now - x.at <= DAY_MS));
    const units = b.balance === null ? null : BigInt(Math.round(Number(b.balance) * 1e6));
    return { ...b, reserved: formatUsdg(reserved), settled24h: formatUsdg(settled), free: units === null ? null : formatUsdg(units > reserved ? units - reserved : 0n) };
  });
  const name = (id?: string) => (!id || id === "main" ? "you" : (p.agents[id]?.name ?? "a removed agent"));
  return {
    address: v.address, frozen: isFrozen(), money, day: { ...s.last24h, left: s.remaining24h, limit: p.perDay }, historyUnreadable: s.historyUnreadable ?? false, ...(s.chainUnreadable ? { chainUnreadable: s.chainUnreadable } : {}),
    limits: { "Per call": p.perCall, "Per 24 hours": p.perDay, "Per merchant host": p.perMerchant, "Per recipient": p.perRecipient, "Per till": p.perTill, ...Object.fromEntries(Object.entries(p.perDayByNetwork).map(([n, x]) => [`Per 24 hours on ${railOf(n)?.label}`, x])) },
    merchants: p.allow, networks: p.networks.map((n) => `${railOf(n)?.symbol} on ${railOf(n)?.label}`),
    agents: Object.values(p.agents).map((a) => ({ ...a, expired: a.expiresAt !== undefined && a.expiresAt <= now })),
    waiting: v.pendingRequests().filter((r) => r.state === "waiting").map((r) => ({ id: r.id, at: r.at, place: r.place, amount: formatUsdg(BigInt(r.amount!)), asset: railOf(r.network!)?.symbol, network: railOf(r.network!)?.label, payTo: r.payTo, agent: name(r.agent), why: r.why })),
    activity: s.recent.map((x) => ({ ...x, network: railOf(x.network)?.label, explorer: x.tx ? railOf(x.network)!.explorerTx + x.tx : null })),
    refused: v.historyById().blocked.slice(-20).reverse().map((b) => ({ at: b.at, place: b.place, why: b.blocked, agent: name(b.agent), ...(b.amount ? { amount: formatUsdg(BigInt(b.amount)), asset: railOf(b.network!)?.symbol } : {}) })),
    site: new URL(SITE).host, lockMinutes: Math.round(IDLE_MS / 60_000),
  };
}

type Body = Record<string, unknown>;
const text = (b: Body, k: string, re: RegExp): string => {
  const x = b[k];
  if (typeof x !== "string" || !re.test(x)) throw new PassError("bad_request", `${k} is missing or not valid.`);
  return x;
};

/** Every change the page can make. */
const ACTIONS: Record<string, (v: Vault, b: Body) => Promise<unknown>> = {
  freeze: async () => (freeze(), { frozen: true }),
  unfreeze: async (v) => (unfreeze(v), { frozen: false }),
  approve: (v, b) => v.decide(text(b, "id", /^[0-9a-f]{6}$/), "approved").then(() => ({ ok: true })),
  deny: (v, b) => v.decide(text(b, "id", /^[0-9a-f]{6}$/), "denied").then(() => ({ ok: true })),
  "remove-agent": async (v, b) => {
    const name = text(b, "name", /^[a-z0-9-]{1,31}$/);
    dropToken(name);
    return { removed: await v.removeAgent(name) };
  },
  // These three talk to the Cashtin site, only when the owner presses the button.
  shares: async (v) => (await signIn(v.account(), slipAt(undefined, undefined), "share"))("GET", "/api/shares"),
  unshare: async (v, b) => (await signIn(v.account(), slipAt(undefined, undefined), "share"))("DELETE", `/api/shares/${text(b, "id", /^[0-9a-f]{20}$/)}`),
  "share-preview": (v, b) => share(v, b, "/api/shares/preview"),
  share: (v, b) => share(v, b, "/api/shares"),
};
const FIELDS = ["status", "amount", "date", "till", "payer", "merchant", "network", "tx"];
async function share(v: Vault, b: Body, path: string) {
  const body = { receipt: text(b, "receipt", /^[0-9a-f]{24}$/), to: text(b, "to", /^0x[0-9a-fA-F]{40}$/), fields: Array.isArray(b.fields) ? b.fields.filter((f) => FIELDS.includes(String(f))) : [], hours: Number(b.hours) || 24 };
  return (await signIn(v.account(), slipAt(undefined, undefined), "share"))("POST", path, body);
}

async function readBody(req: IncomingMessage): Promise<Body> {
  let raw = "";
  for await (const c of req) if ((raw += c).length > 10_000) throw new PassError("bad_request", "Too long.");
  const j = JSON.parse(raw || "{}");
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new PassError("bad_request", "Not an object.");
  return j;
}

export async function runOwner(passphrase: string, o: { port: number; open: boolean }): Promise<void> {
  const vault = await Vault.open(passphrase);
  let key: string | null = randomBytes(24).toString("hex");
  const session = randomBytes(32).toString("hex"), styleNonce = randomBytes(12).toString("hex");
  let host = "", last = Date.now();

  const answer = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${styleNonce}'; style-src 'nonce-${styleNonce}'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    try {
      if (req.headers.host !== host) return answer(res, 421, { error: "wrong_host" });
      const path = (req.url ?? "/").split("?")[0];
      if (req.method === "GET" && path === "/") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(OWNER_PAGE.replaceAll("__NONCE__", styleNonce));
      if (req.method === "POST" && (req.headers.origin !== `http://${host}` || req.headers["content-type"] !== "application/json")) return answer(res, 403, { error: "wrong_origin" });
      if (req.method === "POST" && path === "/session") {
        const b = await readBody(req);
        if (!key || typeof b.key !== "string" || !same(b.key, key)) return answer(res, 401, { error: "link_used" });
        key = null;
        res.setHeader("Set-Cookie", `cashtin_owner=${session}; HttpOnly; SameSite=Strict; Path=/`);
        return answer(res, 200, { ok: true });
      }
      const cookie = /(?:^|; )cashtin_owner=([0-9a-f]{64})/.exec(req.headers.cookie ?? "")?.[1] ?? "";
      if (!same(cookie, session)) return answer(res, 401, { error: "not_signed_in" });
      if (req.method === "GET" && path === "/state") return answer(res, 200, await state(vault));
      // Looking again by itself doesn't keep the wallet unlocked; pressing something does.
      const act = req.method === "POST" && path.startsWith("/do/") ? ACTIONS[path.slice(4)] : undefined;
      if (!act || !Object.hasOwn(ACTIONS, path.slice(4))) return answer(res, 404, { error: "not_found" });
      last = Date.now();
      return answer(res, 200, await act(vault, await readBody(req)));
    } catch (e: any) {
      return answer(res, 400, { error: e instanceof PassError ? e.code : "failed", message: String(e?.message ?? e).slice(0, 400) });
    }
  });
  await new Promise<void>((ok, no) => server.once("error", no).listen(o.port, "127.0.0.1", ok));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `http://${host}/#${key}`;
  process.stderr.write(`Owner page, for this computer only. The link works once:\n  ${url}\nIt locks after ${Math.round(IDLE_MS / 60_000)} idle minutes, or press Ctrl+C.\n`);
  if (o.open) {
    const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["explorer", [url]] : ["xdg-open", [url]];
    spawn(cmd as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  }
  setInterval(() => {
    if (Date.now() - last < IDLE_MS) return;
    process.stderr.write("Locked after being idle.\n");
    process.exit(0);
  }, Math.min(5_000, IDLE_MS));
}
