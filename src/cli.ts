// The `cashtin-wallet` command. Run `cashtin-wallet help` for the list.
import { createInterface } from "node:readline";
import { networkId, RAILS, railOf } from "./chain.js";
import { dropToken, storeToken } from "./credentials.js";
import { formatUsdg, parseUsdg } from "./money.js";
import { ASKS, LIMIT_KEYS, PassError, type AgentRule, type Ask } from "./policy.js";
import { balances, Pass, spendSummary } from "./pass.js";
import { readSlips, signIn, SITE, slipAt } from "./site.js";
import { createWallet, freeze, hasPass, home, isFrozen, passAddress, readBackup, repair, restore, unfreeze, Vault } from "./vault.js";
import { VERSION } from "./version.js";

const HELP = `cashtin-wallet ${VERSION}: a wallet for AI agents that pays x402 APIs, inside limits you set

Pay and look
  call <url> [--method POST] [--data '{}'] [--header 'k: v'] [--max-price 0.01]
  address, balance               wallet address; balances on the enabled networks
  spend                          last 24 hours, what is left, recent payments
  owner                          open the owner page in your browser (local, locks after 15 idle minutes)

Stop and approve
  freeze                         stop all new payments now (no passphrase needed)
  unfreeze
  requests                       calls that wait for your approval
  approve <id> [--minutes 10]    allow exactly that call, once
  deny <id>

Limits (all amounts in USDG or USDC, up to 6 decimals)
  caps                           show all limits and lists
  caps set <key> <amount>        ${LIMIT_KEYS.join(" | ")}
  caps set perDay:base <amount>  a 24-hour limit for one network (robinhood or base)
  allow add|remove <host>        merchants that need no approval ("*.example.com" a domain, "*" all)
  ask <list>                     when to ask you: ${ASKS.join(",")} or none
  network add|remove base        pay USDC on Base too (off by default)

Agents
  agent add <name> [--per-call 0.02] [--per-day 0.50] [--budget 0.10] [--allow host,host] [--for 30d] [--print-token]
  agent list | agent remove <name>
  mcp --agent <name>             start the MCP server for that agent

Slips (signs a message that can't pay)
  slip <id or link>, slips [--as merchant]
  share <id or link> --to <0x address> [--fields status,amount] [--for 24h]
  shares, unshare <id>           both take --site <https://…> (default ${SITE})

Keep it safe
  init [--force]                 make a new wallet (prints the address only)
  passphrase                     change the passphrase
  backup <file>                  one encrypted file; it is read back before this says it worked
  backup check <file>
  restore <file>                 into an empty folder; comes back frozen
  repair [--apply]               after damage: show (and keep) what can still be read
  history clear                  delete readable history; the records that prevent double payments stay

State lives in ${home()} (override with CASHTIN_HOME).
Passphrase: you are asked for it, or CASHTIN_PASSPHRASE.
RPC: CASHTIN_RPC_URL (Robinhood Chain), CASHTIN_BASE_RPC_URL (Base).`;

type Args = { _: string[]; flags: Record<string, string | true>; headers: string[] };
const FLAGS = new Set(["force", "apply", "print-token", "public", "no-open"]);
function parse(argv: string[]): Args {
  const out: Args = { _: [], flags: {}, headers: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split(/=(.*)/s, 2);
      const val = v !== undefined ? v : argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") && !FLAGS.has(k) ? argv[++i] : true;
      if (k === "header" && typeof val === "string") out.headers.push(val);
      else out.flags[k] = val;
    } else out._.push(a);
  }
  return out;
}

function die(msg: string): never {
  console.error(`x ${msg}`);
  process.exit(1);
}

function ask(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) die("No terminal to ask for the passphrase. Set CASHTIN_PASSPHRASE.");
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const out = process.stdout;
      (rl as any)._writeToOutput = (s: string) => out.write(s.includes(question) ? question : s === "\r\n" || s === "\n" ? s : "");
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(a);
    });
  });
}

const passphrase = async () => process.env.CASHTIN_PASSPHRASE ?? (await ask("Wallet passphrase: ", true));
async function newPassphrase(label = "New passphrase"): Promise<string> {
  if (process.env.CASHTIN_NEW_PASSPHRASE) return process.env.CASHTIN_NEW_PASSPHRASE;
  const pw = await ask(`${label} (8+ characters): `, true);
  if ((await ask("Repeat passphrase: ", true)) !== pw) die("Passphrases do not match.");
  return pw;
}
const owner = async () => {
  if (!hasPass()) die("No wallet yet. Run `cashtin-wallet init`.");
  return Vault.open(await passphrase());
};
const json = (v: unknown) => console.log(JSON.stringify(v, null, 2));

function duration(v: string): number {
  const m = /^(\d{1,4})(m|h|d)$/.exec(v);
  if (!m) die(`"${v}" is not a duration like 30m, 24h or 30d.`);
  return Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] as "m" | "h" | "d"];
}
function host(v: string | undefined): string {
  const h = v?.toLowerCase() ?? "";
  if (h !== "*" && !/^(\*\.)?[a-z0-9.-]+(:\d+)?$/.test(h)) die(`"${v ?? ""}" is not a host name (no scheme or path, e.g. api.example.com).`);
  return h;
}
const amount = (v: string | true | undefined, what: string): string => {
  if (typeof v !== "string") die(`Give ${what} an amount, e.g. 10 or 0.05.`);
  parseUsdg(v);
  return v;
};
/** The rules as people read them: agent names instead of ids. */
const shown = (p: ReturnType<Vault["policy"]>) => ({ perCall: p.perCall, perDay: p.perDay, perMerchant: p.perMerchant, perRecipient: p.perRecipient, perTill: p.perTill, perDayByNetwork: p.perDayByNetwork, allow: p.allow, networks: p.networks, ask: p.ask, agents: Object.values(p.agents).map((a) => ({ ...a, ...(a.expiresAt ? { expiresAt: new Date(a.expiresAt).toISOString() } : {}) })) });

async function main() {
  const a = parse(process.argv.slice(2));
  const [cmd, sub, ...rest] = a._;
  const flag = (k: string) => (typeof a.flags[k] === "string" ? (a.flags[k] as string) : undefined);

  switch (cmd) {
    case "init": {
      if (hasPass() && a.flags.force !== true) die(`A wallet already exists (${passAddress()}). With --force the old one is moved aside and a new one is made.`);
      const address = await createWallet(process.env.CASHTIN_PASSPHRASE ?? (await newPassphrase()), a.flags.force === true);
      console.log(address);
      console.error(`Wallet saved in ${home()}. It asks you before it pays a merchant for the first time; list the ones you trust with \`cashtin-wallet allow add <host>\`.\nLose the passphrase or this folder and the funds are gone. Make a copy with \`cashtin-wallet backup <file>\`.\nSend USDG on Robinhood Chain to the address above to fund it.`);
      return;
    }
    case "address": {
      const addr = passAddress();
      if (!addr) die("No wallet yet. Run `cashtin-wallet init`.");
      console.log(addr);
      return;
    }
    case "balance": {
      const v = await owner();
      return json({ address: v.address, balances: await balances(v) });
    }
    case "caps": {
      const v = await owner();
      if (!sub) return json(shown(v.policy()));
      const [key, value] = rest;
      const net = key?.startsWith("perDay:") ? networkId(key.slice(7)) : undefined;
      if (sub !== "set" || !(LIMIT_KEYS.includes(key as any) || net)) die(`Usage: cashtin-wallet caps set <${LIMIT_KEYS.join("|")}|perDay:base> <amount>`);
      const n = amount(value, key);
      return json(shown(await v.changePolicy((p) => void (net ? (p.perDayByNetwork[net] = n) : (p[key as (typeof LIMIT_KEYS)[number]] = n)))));
    }
    case "allow": {
      if (!["add", "remove"].includes(sub ?? "") || !rest[0]) die("Usage: cashtin-wallet allow add|remove <host>");
      const h = host(rest[0]);
      const p = await (await owner()).changePolicy((x) => void (x.allow = sub === "add" ? [...new Set([...x.allow, h])] : x.allow.filter((y) => y !== h)));
      if (sub === "add" && h !== "*" && p.allow.includes("*")) console.error('Note: "*" is still on the list, so every host is allowed. Remove it with `cashtin-wallet allow remove "*"`.');
      return json(shown(p));
    }
    case "ask": {
      const list = sub === "none" ? [] : (sub ?? "").split(",").filter(Boolean);
      if (!sub || !list.every((x) => ASKS.includes(x as Ask))) die(`Usage: cashtin-wallet ask ${ASKS.join(",")} | none. Merchants off your list always need an approval.`);
      return json(shown(await (await owner()).changePolicy((p) => void (p.ask = list as Ask[]))));
    }
    case "network": {
      const n = networkId(rest[0] ?? "");
      if (!["add", "remove"].includes(sub ?? "") || !n) die(`Usage: cashtin-wallet network add|remove <${Object.values(RAILS).map((x) => x.label.split(" ")[0].toLowerCase()).join("|")}>`);
      return json(shown(await (await owner()).changePolicy((p) => void (p.networks = sub === "add" ? [...new Set([...p.networks, n])] : p.networks.filter((x) => x !== n)))));
    }
    case "agent": {
      const name = rest[0];
      const v = await owner();
      if (sub === "list" || !sub) return json(shown(v.policy()).agents);
      if (!name || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(name)) die("Give the agent a short name: lower case letters, digits and -.");
      if (sub === "remove") {
        dropToken(name);
        return json({ removed: name, id: await v.removeAgent(name), note: "It can't pay from now on. A payment it already signed may still settle within 5 minutes." });
      }
      if (sub !== "add") die("Usage: cashtin-wallet agent add|list|remove");
      const ms = duration(flag("for") ?? "30d");
      const rule: AgentRule = { name, expiresAt: Date.now() + ms };
      for (const [k, f] of [["perCall", "per-call"], ["perDay", "per-day"], ["total", "budget"]] as const) if (a.flags[f] !== undefined) rule[k] = amount(a.flags[f], `--${f}`);
      if (flag("allow")) rule.allow = flag("allow")!.split(",").map(host);
      const { token } = await v.addAgent(rule);
      const kept = a.flags["print-token"] !== true && storeToken(name, token);
      if (kept) console.error(`The agent's token is in this computer's credential store. MCP config:\n  "command": "cashtin-wallet", "args": ["mcp", "--agent", "${name}"]`);
      else console.error(`Put this token in the agent's environment as CASHTIN_AGENT_TOKEN. It is shown once:\n  ${token}`);
      return json({ ...rule, expiresAt: new Date(rule.expiresAt!).toISOString() });
    }
    case "freeze":
      freeze();
      return json({ frozen: true, note: "New payments stop now, also after a restart. A payment that is already signed can still settle for up to 5 minutes; `spend` lists it as pending." });
    case "unfreeze":
      unfreeze(await owner());
      return json({ frozen: isFrozen() });
    case "requests":
      return json((await owner()).pendingRequests().filter((r) => r.state === "waiting").map((r) => ({ id: r.id, time: new Date(r.at!).toISOString(), place: r.place, amount: formatUsdg(BigInt(r.amount!)), asset: railOf(r.network!)?.symbol, network: r.network, payTo: r.payTo, agent: r.agent, why: r.why })));
    case "approve":
    case "deny": {
      if (!sub) die(`Usage: cashtin-wallet ${cmd} <id>`);
      const r = await (await owner()).decide(sub, cmd === "approve" ? "approved" : "denied", Math.min(60, Math.max(1, Number(flag("minutes") ?? 10) || 10)));
      return json({ id: r.id, decision: r.decision, place: r.place, amount: formatUsdg(BigInt(r.amount!)), payTo: r.payTo, ...(cmd === "approve" ? { validUntil: new Date(r.until).toISOString(), note: "Valid for exactly this call, once. Limits and a freeze still apply." } : {}) });
    }
    case "spend":
      return json(await spendSummary(await owner(), 20));
    case "owner": {
      if (!hasPass()) die("No wallet yet. Run `cashtin-wallet init`.");
      const { runOwner } = await import("./owner.js");
      return runOwner(await passphrase(), { port: Number(flag("port")) || 0, open: a.flags["no-open"] !== true });
    }
    case "call": {
      if (!sub) die("Usage: cashtin-wallet call <url> [--method POST] [--data '{}'] [--max-price 0.01]");
      const headers: Record<string, string> = {};
      for (const h of a.headers) {
        const i = h.indexOf(":");
        if (i > 0) headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
      }
      const data = flag("data");
      let parsed: unknown;
      if (data !== undefined) {
        try {
          parsed = JSON.parse(data);
        } catch {
          /* raw body */
        }
      }
      const pass = process.env.CASHTIN_AGENT_TOKEN ? Pass.agent(process.env.CASHTIN_AGENT_TOKEN) : new Pass(await owner());
      const r = await pass.call({ url: sub, method: flag("method"), ...(parsed !== undefined ? { json: parsed } : data !== undefined ? { body: data } : {}), headers, maxPrice: flag("max-price") });
      json(r);
      if (r.status >= 400) process.exitCode = 2;
      return;
    }
    case "slip":
    case "slips": {
      if (cmd === "slip" && !sub) die("Usage: cashtin-wallet slip <id or link>");
      return json(await readSlips((await owner()).account(), cmd === "slip" ? { slip: sub, site: flag("site") } : { site: flag("site"), as: flag("as") === "merchant" ? "merchant" : "payer" }));
    }
    case "share": {
      const to = flag("to");
      if (!sub || !to || !/^0x[0-9a-fA-F]{40}$/.test(to)) die("Usage: cashtin-wallet share <slip> --to <0x address> [--fields status,amount] [--for 24h]");
      const at = slipAt(sub, flag("site")), ms = duration(flag("for") ?? "24h");
      const site = await signIn((await owner()).account(), at, "share");
      const body = { receipt: at.id, to, fields: (flag("fields") ?? "status").split(","), hours: Math.ceil(ms / 3_600_000) };
      if (process.stdin.isTTY && !process.env.CASHTIN_PASSPHRASE) {
        json(await site("POST", "/api/shares/preview", body));
        if (!/^y(es)?$/i.test(await ask(`${to} will see exactly the fields above. Share? (y/N) `))) die("Nothing was shared.");
      }
      return json(await site("POST", "/api/shares", body));
    }
    case "shares":
      return json(await (await signIn((await owner()).account(), slipAt(undefined, flag("site")), "share"))("GET", "/api/shares"));
    case "unshare":
      if (!sub || !/^[0-9a-f]{20}$/.test(sub)) die("Usage: cashtin-wallet unshare <id>");
      return json(await (await signIn((await owner()).account(), slipAt(undefined, flag("site")), "share"))("DELETE", `/api/shares/${sub}`));
    case "passphrase": {
      const old = await passphrase();
      await Vault.open(old);
      await Vault.changePassphrase(old, await newPassphrase());
      return json({ changed: true, note: "Older backups still open with the passphrase they were made with." });
    }
    case "backup": {
      const file = sub === "check" ? rest[0] : sub;
      if (!file) die("Usage: cashtin-wallet backup <file> | backup check <file>");
      const pw = await passphrase();
      if (sub === "check") return json({ readable: true, ...readBackup(file, pw) });
      const b = (await Vault.open(pw)).backup(file, pw, process.env.CASHTIN_NEW_PASSPHRASE ?? pw);
      return json({ file, ...b, verified: true, note: "Encrypted with your passphrase. Anyone with the file and the passphrase has the funds; without the passphrase nobody can open it, also not Cashtin." });
    }
    case "restore": {
      if (!sub) die("Usage: cashtin-wallet restore <file>");
      const pw = await passphrase();
      const b = await restore(sub, pw, process.env.CASHTIN_NEW_PASSPHRASE ?? pw);
      return json({ restored: true, ...b, frozen: true, note: "Payments made after this backup are not in it. The wallet is frozen and its 24-hour budget is held for 24 hours. Agents need new tokens. Check `balance`, then `unfreeze`." });
    }
    case "repair":
      if (!hasPass()) die("There is no pass.json here. Use `cashtin-wallet restore <file>`.");
      return json(await repair(await passphrase(), a.flags.apply === true));
    case "history":
      if (sub !== "clear") die("Usage: cashtin-wallet history clear");
      await (await owner()).clearHistory();
      return json({ cleared: true, kept: "Amounts, times, recipients and signatures' ids, which the limits and the double-payment check need." });
    case "mcp": {
      const { runMcp } = await import("./mcp.js");
      return runMcp(flag("agent"));
    }
    case "version":
    case "--version":
      console.log(VERSION);
      return;
    case undefined:
    case "help":
    case "--help":
      console.log(HELP);
      return;
    default:
      die(`Unknown command "${cmd}". Run \`cashtin-wallet help\`.`);
  }
}

main().catch((e) => die(e instanceof PassError ? `${e.code}: ${e.message}` : String(e?.message ?? e)));
