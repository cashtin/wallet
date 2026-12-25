// Packs the wallet for the download folder of the site. Never replaces a file that is already there.
// Run after the tests: node scripts/release.mjs [target folder]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, copyFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), ".."), out = resolve(process.argv[2] ?? join(root, "../app/public/wallet"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = `cashtin-wallet-${version}.tgz`, dir = mkdtempSync(join(tmpdir(), "cashtin-pack-"));
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const die = (m) => { rmSync(dir, { recursive: true, force: true }); console.error(m); process.exit(1); };

execFileSync("node", ["build.mjs"], { cwd: root });
execFileSync("npm", ["pack", "--silent", "--pack-destination", dir], { cwd: root });
execFileSync("tar", ["xzf", name], { cwd: dir });
const files = readdirSync(join(dir, "package"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(join(dir, "package").length + 1)).sort();
const allowed = ["CHANGELOG.md", "LICENSE", "README.md", "SECURITY.md", "dist/cli.js", "package.json"];
if (files.join() !== allowed.join()) die(`Unexpected files in the package: ${files.join(", ")}`);
for (const f of files) {
  const text = readFileSync(join(dir, "package", f), "utf8");
  const hit = text.match(/\/Users\/[a-z]+|\/home\/[a-z]+\/|PRIVATE KEY-----|sk_live_|ghp_[A-Za-z0-9]{20}|[\w.]+@gmail\.com|(?:key|secret)["' ]*[:=]["' ]*0x[0-9a-f]{64}/i);
  if (hit) die(`${f} holds something that must not ship (${hit[0].slice(0, 12)}…)`);
}
const target = join(out, name);
if (existsSync(target) && sha(target) !== sha(join(dir, name))) die(`${name} is already in ${out} with other contents. Raise the version.`);
if (!existsSync(target)) copyFileSync(join(dir, name), target);
const sums = readdirSync(out).filter((f) => f.endsWith(".tgz")).sort().map((f) => `${sha(join(out, f))}  ${f}\n`).join("");
writeFileSync(join(out, "SHA256SUMS"), sums);
rmSync(dir, { recursive: true, force: true });
console.log(`${name}: ${files.length} files\n${sums}`);
