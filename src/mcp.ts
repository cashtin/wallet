// `cashtin-wallet mcp`: a stdio MCP server that lets an agent pay x402 APIs from the local wallet.
// There is deliberately no tool that changes rules, approves, unfreezes, reads slips or shows another agent's
// payments: only the owner can, with the passphrase. Who the agent is comes from its token, not from anything it says.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readToken } from "./credentials.js";
import { PassError } from "./policy.js";
import { balances, Pass, searchLanes, spendSummary } from "./pass.js";
import { Vault } from "./vault.js";
import { VERSION } from "./version.js";

const LIMITS_NOTE =
  "Limits (per call, per 24 hours, per merchant, a merchant list, networks, and an approval for new or changed merchants) are enforced by the wallet before anything is signed. The owner sets them; nothing on this server can change or bypass them.";

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const failure = (e: any) => ({ isError: true, content: [{ type: "text" as const, text: e instanceof PassError ? `${e.code}: ${e.message}` : String(e?.message ?? e) }] });
const tool = <A>(fn: (a: A) => Promise<unknown>) => async (a: A) => fn(a).then(text, failure);

function die(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function session(agent?: string): Promise<Pass> {
  const token = process.env.CASHTIN_AGENT_TOKEN ?? (agent ? (readToken(agent) ?? undefined) : undefined);
  const passphrase = process.env.CASHTIN_PASSPHRASE;
  delete process.env.CASHTIN_AGENT_TOKEN;
  delete process.env.CASHTIN_PASSPHRASE;
  if (token) return Pass.agent(token);
  if (agent) die(`There is no token for the agent "${agent}" on this computer. The owner makes one with \`cashtin-wallet agent add ${agent}\`.`);
  if (!passphrase) die("Start this server as an agent the owner made: `cashtin-wallet mcp --agent <name>`. See `cashtin-wallet agent add`.");
  process.stderr.write("Warning: CASHTIN_PASSPHRASE in an MCP config also opens the owner commands to anyone who can read that file. Use `cashtin-wallet agent add <name>` and `mcp --agent <name>` instead.\n");
  return new Pass(await Vault.open(passphrase));
}

export async function runMcp(agent?: string) {
  let pass: Pass;
  try {
    pass = await session(agent);
  } catch (e: any) {
    die(`${e?.message ?? e}`);
  }
  const { vault } = pass;
  // A passphrase session is the owner's, but the agent behind this server still gets an agent's view.
  const scoped = new Proxy(vault, { get: (t, k) => (k === "isOwner" ? false : Reflect.get(t, k, t)) });
  const server = new McpServer({ name: "cashtin-wallet", version: VERSION });

  server.registerTool(
    "cashtin_wallet",
    { title: "Wallet status", description: `The wallet address, its balances, this agent's limits and what it spent in the last 24 hours. ${LIMITS_NOTE}`, inputSchema: {} },
    tool(async () => {
      const { recent: _, ...s } = await spendSummary(scoped, 0);
      return { address: pass.address, balances: await balances(vault), ...s };
    }),
  );

  server.registerTool(
    "cashtin_shops",
    {
      title: "Search shops (paid APIs)",
      description: "Search the Cashtin shops index of x402 APIs. Each result has url, name, priceUsd, networks, payers30d and offersForThisWallet: listed offers this wallet may pay. That is the index's word; the real price and network come from the shop when you call it.",
      inputSchema: { query: z.string().min(2).describe("What you need, in a few words."), limit: z.number().int().min(1).max(20).optional() },
    },
    tool(({ query, limit }: { query: string; limit?: number }) => searchLanes(query, limit ?? 10, vault.policy().networks)),
  );

  server.registerTool(
    "cashtin_call",
    {
      title: "Call an x402 API and pay its price",
      description: `Call a URL. If it answers 402 with an x402 v2 price on a network the owner enabled, the wallet signs a payment for exactly that price and repeats the request. ${LIMITS_NOTE} A refused call signs nothing. Use maxPrice to set a lower limit for this one call. Returns status, body (cut at 20,000 characters) and payment info. Only paid.outcome "settled" means the money moved (read from the chain). On "unconfirmed" without an answer, or on payment_pending, do not repeat the call or look for another way to pay: check cashtin_spend first. On approval_needed, tell the owner the request number and wait; do not try other addresses or amounts.`,
      inputSchema: {
        url: z.string().describe("https:// URL to call."),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional().describe("Defaults to GET, or POST when body or json is given."),
        json: z.any().optional().describe("JSON request body (sets content-type: application/json)."),
        body: z.string().optional().describe("Raw request body, when json is not used."),
        headers: z.record(z.string(), z.string()).optional(),
        maxPrice: z.string().regex(/^\d+(\.\d{1,6})?$/).optional().describe('Highest price you accept for this call in USDG or USDC, e.g. "0.01". Stricter only.'),
      },
    },
    tool((a: any) => pass.call({ url: a.url, method: a.method, json: a.json, body: a.body, headers: a.headers, maxPrice: a.maxPrice })),
  );

  server.registerTool(
    "cashtin_spend",
    {
      title: "Spend summary",
      description: `This agent's own totals for the last 24 hours, its remaining budget, recent payments and requests that wait for the owner. ${LIMITS_NOTE}`,
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("How many recent payments to list (default 20).") },
    },
    tool(({ limit }: { limit?: number }) => spendSummary(scoped, limit ?? 20)),
  );

  await server.connect(new StdioServerTransport());
  process.stderr.write(`Cashtin Wallet MCP ${VERSION} ready, wallet ${pass.address}\n`);
}
