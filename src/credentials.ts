// Agent tokens in the operating system's credential store, so no secret has to sit in an MCP config file.
// macOS: Keychain through /usr/bin/security. Linux: the Secret Service through secret-tool (libsecret).
// Elsewhere the token is shown once and goes into CASHTIN_AGENT_TOKEN.
// The secret goes in over stdin, never as an argument that other processes could list.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { home } from "./vault.js";

const SERVICE = "cashtin-wallet";
const account = (id: string) => `${id}@${createHash("sha256").update(home()).digest("hex").slice(0, 12)}`;
const keychain = () => (process.env.CASHTIN_KEYCHAIN ? [process.env.CASHTIN_KEYCHAIN] : []);
const run = (cmd: string, args: string[], input?: string) => {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", timeout: 15_000, stdio: ["pipe", "pipe", "pipe"] });
  return r.status === 0 ? r.stdout : null;
};
const quoted = (v: string) => `"${v.replace(/["\\]/g, "\\$&")}"`;

export function storeToken(id: string, token: string): boolean {
  if (process.platform === "darwin") {
    run("/usr/bin/security", ["-i"], `add-generic-password -U -s ${quoted(SERVICE)} -a ${quoted(account(id))} -w ${quoted(token)} ${keychain().map(quoted).join(" ")}\n`);
    return readToken(id) === token;
  }
  if (process.platform === "linux") return run("secret-tool", ["store", `--label=Cashtin Wallet ${id}`, "service", SERVICE, "account", account(id)], token) !== null && readToken(id) === token;
  return false;
}

export function readToken(id: string): string | null {
  const out =
    process.platform === "darwin" ? run("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", account(id), "-w", ...keychain()])
    : process.platform === "linux" ? run("secret-tool", ["lookup", "service", SERVICE, "account", account(id)])
    : null;
  return out?.trim() || null;
}

export function dropToken(id: string) {
  if (process.platform === "darwin") run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", account(id), ...keychain()]);
  if (process.platform === "linux") run("secret-tool", ["clear", "service", SERVICE, "account", account(id)]);
}
