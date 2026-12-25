![Cashtin: a cash register for AI agents. Spending limits, private receipts.](https://raw.githubusercontent.com/cashtin/wallet/main/assets/banner.png)

# Cashtin Wallet

A wallet for AI agents that runs on your computer. It pays APIs that charge per call over x402, and it checks your limits before it signs. The agent can spend inside the limits. It can't change them.

One command, `cashtin-wallet`, with three ways in: a command line and a local owner page for you, and an MCP server for your agent.

## Read this first

- Beta, version 0.2.3. Keep small amounts in it.
- It pays in USDG on Robinhood Chain. USDC on Base works too, after you turn it on.
- It only takes x402 version 2 offers with the `exact` scheme. It refuses every other network, token and scheme, and never bridges or switches on its own.
- It needs no gas. The merchant's facilitator submits the transfer.
- Payments are public on their chain: both wallets, the amount and the time.

## Install

Node 20 or newer, on macOS or Linux. Windows hasn't been tested.

```sh
git clone https://github.com/cashtin/wallet.git cashtin-wallet
cd cashtin-wallet
npm ci
npm run build
npm install -g .
cashtin-wallet                # prints the version and every command
```

Keep the folder, the command runs from it. The npm package isn't published yet. Version 0.2.2 is also on our site as a download, with its checksum: https://cashtin.app/docs

## Set up

```sh
cashtin-wallet init                           # asks for a passphrase, prints the address
cashtin-wallet backup ~/cashtin-backup.json   # one encrypted file; keep it somewhere else
cashtin-wallet allow add api.example.com      # a merchant it may pay without asking
cashtin-wallet agent add claude               # gives one agent its own permission
```

Send USDG on Robinhood Chain to the address. Without the passphrase nobody can open the wallet, and that includes us.

## Connect an agent

`agent add claude` prints the right config. On macOS and most Linux desktops the agent's token goes into the system's credential store, so the config holds no secret:

```json
{
  "mcpServers": {
    "cashtin-wallet": { "command": "cashtin-wallet", "args": ["mcp", "--agent", "claude"] }
  }
}
```

With Claude Code: `claude mcp add cashtin-wallet -- cashtin-wallet mcp --agent claude`

Where there is no credential store, add `--print-token`. The token is shown once; pass it as `CASHTIN_AGENT_TOKEN`.

The agent gets four tools: `cashtin_wallet`, `cashtin_shops`, `cashtin_call` and `cashtin_spend`. None of them changes a limit, approves a request, opens a slip or returns a key. An agent sees only its own payments.

## Limits

| Limit | Default | Counts |
|---|---|---|
| `perCall` | 0.05 | one payment |
| `perDay` | 5 | everything in the last 24 hours, all agents and networks together |
| `perMerchant` | 1 | one host, 24 hours |
| `perRecipient` | 1 | one receiving address, 24 hours |
| `perTill` | 1 | one till or endpoint, 24 hours |
| `perDay:base`, `perDay:robinhood` | off | one network, 24 hours |

```sh
cashtin-wallet caps
cashtin-wallet caps set perDay 10
cashtin-wallet agent add scout --per-call 0.02 --budget 0.50 --allow api.example.com --for 7d
```

USDG and USDC count as one dollar each. If one of them loses its peg, the limits still count units.

A payment counts from the moment the wallet signs it. It stops counting only when the chain shows that the signature expired unused. What a merchant says about a payment decides nothing.

## When it asks you

A new merchant, a new receiving address, a price above the last one, or a different network needs your approval. The agent gets a request number and waits.

```sh
cashtin-wallet requests
cashtin-wallet approve r1a2b3 --minutes 10    # this exact call, once
cashtin-wallet deny r1a2b3
```

Approval never goes over a limit. Change what it asks about with `cashtin-wallet ask`.

## Stop everything

```sh
cashtin-wallet freeze
```

It works without the passphrase, at once, and survives a restart. A payment signed just before can still settle for up to 5 minutes. `unfreeze` needs the passphrase.

## The owner page

`cashtin-wallet owner` opens a page on your own machine with balances, open payments, limits, agents, requests and slips. It listens on 127.0.0.1 only and locks after 15 idle minutes.

## Slips and proof

```sh
cashtin-wallet slips
cashtin-wallet slip <id or link>
cashtin-wallet share <id> --to 0x… --fields status,amount --for 24h
cashtin-wallet unshare <share id>
```

The wallet signs a fixed sentence that can't move money. A slip is private. With `share` one other wallet sees the fields you picked, until the time is up or you take it back. What they copied stays copied.

## Backup, restore, repair

```sh
cashtin-wallet backup check ~/cashtin-backup.json
cashtin-wallet restore ~/cashtin-backup.json    # into an empty folder
cashtin-wallet repair                           # shows what is readable; add --apply
```

A restored or repaired wallet comes back frozen and assumes its 24-hour budget is used, because payments made after the backup aren't in it.

## Upgrade from 0.1.x

Install the new version and run any command that needs your passphrase. The wallet checks the new files before it uses them. Your key, address, limits and allow-list stay, and payments of the last 24 hours keep counting. The old files are then removed, because they held full addresses of the calls. `caps.json` stays with a note that makes 0.1.x refuse to pay, so two versions can't count apart.

Make a copy of the folder first if you want to go back.

## Files

Everything is in `~/.cashtin`, or in `CASHTIN_HOME`.

| File | Holds |
|---|---|
| `pass.json` | the payment key, encrypted under your passphrase (scrypt, AES-256-GCM) |
| `vault/keys.json` | the key for the records and the owner key, encrypted the same way |
| `vault/guard.log` | what is needed to never pay twice; encrypted, never deleted |
| `vault/history.log` | readable history; encrypted, `history clear` empties it |
| `vault/requests.log` | approval requests and answers; encrypted |
| `FROZEN` | present while frozen |

If a record is missing, changed or out of order, the wallet refuses to pay and says so.

## What it can't protect against

- An agent with a shell, running as you. It can read its own token and look into the memory of a running wallet process. Put such an agent in a container or under another user.
- A bad merchant. It can take your 0.02 and answer with nonsense. Limits cap the damage.
- A lost passphrase together with a lost backup.

Nobody independent has audited this wallet.

## Which nodes it asks

To prove a payment or show a balance, the wallet reads the chain through a public node. It asks the network's own node first. If that one can't be read, for example because your internet provider blocks it, it asks a stand-in:

| Network | First | Then |
|---|---|---|
| Robinhood Chain | `rpc.mainnet.chain.robinhood.com` | `robinhood.rpc.pinax.network`, `robinhood-mainnet.drpc.org` |
| Base | `mainnet.base.org` | `base-rpc.publicnode.com`, `base.drpc.org` |

A node sees your IP address, your wallet address and the payment it is asked about. It never gets your key. Set your own node and only that one is asked.

A wrong answer can't make the wallet sign. An unpaid amount returns to your budget only if the first node says so, or two stand-ins agree. If no node can be read, the wallet tells you and keeps the amount counted.

## Where the limits are in the code

| Question | File |
|---|---|
| When is a payment refused, or held for you? | `src/policy.ts` |
| What happens before and after a signature? | `src/pass.ts` |
| How are the records and the 24-hour totals kept? | `src/vault.ts`, `src/seal.ts` |
| When does a payment count as settled? | `src/evidence.ts` |
| What can an agent ask for? | `src/mcp.ts` |

Real payments made with this wallet, with transaction links: https://cashtin.app/proof

## Environment

| Variable | Use |
|---|---|
| `CASHTIN_HOME` | another folder |
| `CASHTIN_PASSPHRASE` | for scripts; otherwise you are asked. Don't put it in an agent's config |
| `CASHTIN_AGENT_TOKEN` | an agent's token, when there is no credential store |
| `CASHTIN_RPC_URL`, `CASHTIN_BASE_RPC_URL` | your own nodes; several with commas, first one first |

## Develop

```sh
npm ci && npm test
node examples/agent.ts     # quote, limit, mock payment, slip; no funds
```

Licensed under MIT. Part of Cashtin, https://cashtin.app
