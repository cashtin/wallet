// Opens a test wallet's vault from outside the CLI, to look at it and to make time pass. Test folders only.
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "node_modules", ".cache", `vault-tool-${process.pid}.mjs`);
mkdirSync(dirname(out), { recursive: true });
await build({ stdin: { contents: 'export * from "./vault.ts"; export * from "./policy.ts"; export * from "./money.ts";', resolveDir: join(here, "..", "src"), loader: "ts" }, outfile: out, bundle: true, platform: "node", format: "esm", packages: "external", logLevel: "error" });
export const lib = await import(pathToFileURL(out));

export const PASS = "test-passphrase-123";
export const vaultOf = (home, pass = PASS) => lib.Vault.at(join(home, "vault"), pass, () => { throw new Error("the test tool has no payment key"); });
export const signedCount = (home) => { try { return vaultOf(home).guard.read().filter((l) => l.status === "signed").length; } catch { return 0; } };
/** Moves every record `s` seconds into the past. */
export function age(home, s) {
  const v = vaultOf(home);
  v.guard.write(v.guard.read().map((l) => ({ ...l, ...(l.at ? { at: l.at - s * 1000 } : {}), ...(l.validBefore ? { validBefore: l.validBefore - s } : {}), ...(l.until ? { until: l.until - s * 1000 } : {}) })));
}
/** Adds a payment line as the wallet would have written it. */
export function addPayment(home, p, host = "api.example.com") {
  const v = vaultOf(home);
  v.guard.append({ at: Date.now(), network: "eip155:4663", payTo: "0x" + "33".repeat(20), host: v.key("host", host), till: v.key("till", host), agent: "main", status: "unconfirmed", ...p });
}
