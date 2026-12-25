// End-to-end tests against dist/cli.js with a throwaway CASHTIN_HOME and the local mock merchant.
// Run: node build.mjs && node test/run-tests.mjs   (the chain is faked; the balance test needs CASHTIN_RPC_URL)
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { addPayment, vaultOf } from "./vault-tool.mjs";
import { startMock, PAY_TO } from "./mock-402.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "..", "dist", "cli.js");
const HOME = mkdtempSync(join(tmpdir(), "cashtin-wallet-test-"));
const env = { ...process.env, CASHTIN_HOME: HOME, CASHTIN_PASSPHRASE: "test-passphrase-123" };

function run(args, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...env, ...extraEnv }, timeout: 90_000 }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  -- ${detail}` : ""}`);
}

const { server, state, port } = await startMock();
const A = `127.0.0.1:${port}`; // merchant host 1
const REAL_RPC = process.env.CASHTIN_RPC_URL;
env.CASHTIN_RPC_URL = `http://${A}/rpc`;
const B = `localhost:${port}`; // merchant host 2 (same server, different host for caps)

try {
  // init / address
  const init = await run(["init"]);
  const address = init.stdout;
  check("init prints only an address", init.code === 0 && /^0x[0-9a-fA-F]{40}$/.test(address), init.stdout);
  const keyfile = readFileSync(join(HOME, "pass.json"), "utf8");
  const kf = JSON.parse(keyfile);
  check("pass.json is encrypted (scrypt + aes-256-gcm, no privateKey field)", kf.kdf === "scrypt" && kf.cipher === "aes-256-gcm" && !/privateKey/i.test(keyfile) && kf.ciphertext.length === 64);
  if (process.platform !== "win32") check("pass.json mode 0600", (statSync(join(HOME, "pass.json")).mode & 0o777) === 0o600);
  const addr = await run(["address"]);
  check("address matches init", addr.stdout === address, addr.stdout);
  const again = await run(["init"]);
  check("init refuses to overwrite without --force", again.code !== 0 && /already exists/.test(again.stderr), again.stderr);
  const wrong = await run(["call", `http://${A}/price`], { CASHTIN_PASSPHRASE: "wrong-passphrase" });
  check("wrong passphrase is rejected", wrong.code !== 0 && /Wrong passphrase/.test(wrong.stderr), wrong.stderr);
  const caps = JSON.parse((await run(["caps"])).stdout);
  check("default caps written", caps.perCall === "0.05" && caps.perDay === "5.00" && caps.perMerchant === "1.00" && caps.allow.length === 0 && caps.networks.join() === "eip155:4663" && caps.ask.length === 4, JSON.stringify(caps));

  // the rest of this file is about prices and limits, so the merchant is listed and changes aren't asked about
  await run(["allow", "add", "*"]);
  await run(["ask", "none"]);

  // free call
  const free = await run(["call", `http://${A}/free`]);
  check("non-402 call passes through unpaid", free.code === 0 && JSON.parse(free.stdout).paid === null);

  // paid call (header) and paid call (body-only 402)
  const p1 = await run(["call", `http://${A}/price?amt=10000`]);
  const r1 = p1.code === 0 ? JSON.parse(p1.stdout) : null;
  check("paid call 0.01 USDG: merchant recovered signer = pass", r1?.status === 200 && state.verified.at(-1)?.signer.toLowerCase() === address.toLowerCase() && state.verified.at(-1)?.value === "10000" && state.verified.at(-1)?.to === PAY_TO, p1.stdout.slice(0, 300) + p1.stderr);
  check("receipt + PAYMENT-RESPONSE surfaced", r1?.paid?.receipt === "rcpt_test_1" && r1?.paid?.settlement?.success === true && /^0x(ab){32}$/.test(r1?.paid?.tx ?? ""));
  const p2 = await run(["call", `http://${A}/bodyonly?amt=10000`, "--method", "POST", "--data", '{"q":1}']);
  check("402 with body only (no header) is paid", p2.code === 0 && JSON.parse(p2.stdout).status === 200 && state.verified.length === 2, p2.stderr);

  // refusals: nothing signed
  let sigs = state.signatures;
  const over = await run(["call", `http://${A}/price?amt=60000`]);
  check("perCall: 0.06 > 0.05 refused, nothing signed", over.code !== 0 && /over_per_call_cap/.test(over.stderr) && state.signatures === sigs, over.stderr);
  const mp = await run(["call", `http://${A}/price?amt=10000`, "--max-price", "0.005"]);
  check("maxPrice 0.005 refuses a 0.01 call, nothing signed", mp.code !== 0 && /over_max_price/.test(mp.stderr) && state.signatures === sigs, mp.stderr);
  const base = await run(["call", `http://${A}/base?amt=1000`]);
  check("Base is refused while it is off", base.code !== 0 && /network_not_allowed|unsupported_payment/.test(base.stderr) && state.signatures === sigs, base.stderr);

  // malformed 402 offers: refused, nothing signed
  for (const [path, code, what] of [
    ["/badheader", "not_x402", "garbage PAYMENT-REQUIRED header, no body"],
    ["/arrayheader", "not_x402", "header that decodes to an array"],
    ["/v1", "unsupported_payment", "x402Version 1"],
    ["/zero", "unsupported_payment", "amount 0"],
    ["/zeropayto", "unsupported_payment", "payTo zero address"],
    ["/flood", "not_x402", "40 payment options"],
    ["/empty", "not_x402", "empty accepts"],
  ]) {
    const r = await run(["call", `http://${A}${path}`]);
    check(`malformed 402 (${what}) refused, nothing signed`, r.code !== 0 && r.stderr.includes(code) && state.signatures === sigs, r.stderr);
  }

  // perMerchant: host A has 0.02; cap 0.03
  await run(["caps", "set", "perMerchant", "0.03"]);
  const pm = await run(["call", `http://${A}/price?amt=20000`]);
  check("perMerchant: 0.02 + 0.02 > 0.03 on host A refused", pm.code !== 0 && /over_merchant_cap/.test(pm.stderr) && state.signatures === sigs, pm.stderr);
  const pmB = await run(["call", `http://${B}/price?amt=20000`]);
  check("perMerchant: same price on host B (fresh) is paid", pmB.code === 0 && JSON.parse(pmB.stdout).status === 200, pmB.stderr || pmB.stdout.slice(0, 200));
  await run(["caps", "set", "perMerchant", "1.00"]);

  // perDay: total now 0.04; cap 0.05
  await run(["caps", "set", "perDay", "0.05"]);
  sigs = state.signatures;
  const pd = await run(["call", `http://${B}/price?amt=20000`]);
  check("perDay: 0.04 + 0.02 > 0.05 refused", pd.code !== 0 && /over_daily_cap/.test(pd.stderr) && state.signatures === sigs, pd.stderr);
  const pdOk = await run(["call", `http://${B}/price?amt=10000`]);
  check("perDay: 0.04 + 0.01 = 0.05 is allowed (cap inclusive)", pdOk.code === 0, pdOk.stderr);
  await run(["caps", "set", "perDay", "5.00"]);

  // allow-list
  await run(["allow", "add", B]);
  await run(["allow", "remove", "*"]);
  sigs = state.signatures;
  const reqs = state.verified.length;
  const al = await run(["call", `http://${A}/price?amt=1000`]);
  check("allow-list: host A needs an approval, nothing signed", al.code !== 0 && /approval_needed/.test(al.stderr) && state.signatures === sigs, al.stderr);
  const alB = await run(["call", `http://${B}/price?amt=1000`]);
  check("allow-list: listed host B is paid", alB.code === 0 && state.verified.length === reqs + 1, alB.stderr);
  const badCap = await run(["caps", "set", "perDay", "-1"]);
  check("caps set rejects a bad value", badCap.code !== 0);

  // spend
  const sp = JSON.parse((await run(["spend"])).stdout);
  check("spend: 24h total 0.051 over 5 payments", sp.last24h.total === "0.051" && sp.last24h.payments === 5, JSON.stringify(sp.last24h));
  const guard = vaultOf(HOME).guard.read();
  check("the record never contains the key or the signature", !JSON.stringify(guard).includes("signature") && !JSON.stringify(guard).includes(kf.ciphertext));
  check("signed lines record validBefore", guard.filter((l) => l.status === "signed").every((l) => l.validBefore > 1.7e9));

  // reconcile: expired payments the chain says were never used stop counting
  const nonce = () => "0x" + randomBytes(32).toString("hex");
  const old = Math.floor(Date.now() / 1000) - 600;
  const unused = nonce(), used = nonce(), fresh = nonce();
  const add = (id, units, validBefore, status = "unconfirmed") => addPayment(HOME, { id, amount: String(units), at: (old - 60) * 1000, payTo: PAY_TO, status, validBefore }, A);
  add(unused, 10_000, old); add(used, 1, old); add(fresh, 2, Math.floor(Date.now() / 1000) + 300, "signed");
  state.settledNonces.add(used);
  state.transfers.set(used, { tx: "0x" + "5e".repeat(32), payer: address, amount: 1 });
  const dead = JSON.parse((await run(["spend"], { CASHTIN_RPC_URL: "http://127.0.0.1:9/" })).stdout);
  check("reconcile fails closed: RPC down, nothing released", dead.last24h.total === "0.061003", dead.last24h.total);
  const rec = JSON.parse((await run(["spend"], { CASHTIN_RPC_URL: `http://${A}/rpc` })).stdout);
  check("reconcile: unused expired 0.01 released, used + unexpired still count", rec.last24h.total === "0.051003" && rec.last24h.payments === 7, JSON.stringify(rec.last24h));
  const st = Object.fromEntries(vaultOf(HOME).payments().map((p) => [p.id, p.status]));
  check("reconcile marks released / settled, leaves the unexpired one", st[unused] === "released" && st[used] === "settled" && st[fresh] === "signed", JSON.stringify([st[unused], st[used], st[fresh]]));
  const reads = () => state.stateReads.filter((n) => n === unused || n === used).length;
  const before = reads();
  await run(["spend"], { CASHTIN_RPC_URL: `http://${A}/rpc` });
  check("reconcile never asks again about a closed payment", before > 0 && reads() === before, `${reads() - before} extra reads`);

  check("merchant saw no invalid signatures", state.failures.length === 0, state.failures.join("; "));

  // balance against Robinhood Chain
  if (REAL_RPC) {
    const bal = await run(["balance"], { CASHTIN_RPC_URL: REAL_RPC });
    const b = bal.code === 0 ? JSON.parse(bal.stdout) : null;
    check(`balance via CASHTIN_RPC_URL`, b?.balances?.[0]?.balance === "0", bal.stdout || bal.stderr);
  } else console.log("SKIP  balance (set CASHTIN_RPC_URL)");

  // MCP over stdio
  const mcp = await new Promise((resolve) => execFile(process.execPath, [join(here, "mcp-client.mjs"), CLI, `http://${A}/price?amt=1000`, `http://${B}/price?amt=2000`], { env, timeout: 90_000 }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr })));
  let m = null;
  try {
    m = JSON.parse(mcp.stdout);
  } catch {}
  check("MCP lists exactly cashtin_wallet, cashtin_shops, cashtin_call, cashtin_spend", JSON.stringify(m?.tools) === JSON.stringify(["cashtin_call", "cashtin_shops", "cashtin_spend", "cashtin_wallet"]), mcp.stdout.slice(0, 300) + mcp.stderr.slice(0, 300));
  check("MCP has no tool that edits caps/allow", m && !m.tools.some((t) => /cap|allow|limit|config/i.test(t)));
  check("MCP cashtin_wallet returns address + limits", m?.wallet?.address === address && m?.wallet?.limits?.perDay === "5.00", JSON.stringify(m?.wallet ?? {}).slice(0, 300));
  check("MCP cashtin_call refuses a host off the allow-list", m?.refused?.isError === true && /approval_needed/.test(m?.refused?.text), m?.refused?.text);
  check("MCP cashtin_call pays an allowed host", m?.paid?.status === 200 && m?.paid?.paid?.amount === "0.002", JSON.stringify(m?.paid ?? {}).slice(0, 300));
  check("MCP maxPrice is stricter only", m?.maxPrice?.isError === true && /over_max_price/.test(m?.maxPrice?.text), m?.maxPrice?.text);
} finally {
  server.close();
  rmSync(HOME, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
