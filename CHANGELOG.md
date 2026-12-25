# Changelog

## 0.2.3

No change to your files, your limits or how the wallet pays.

- The source is public, and the package is on npm.
- `SECURITY.md` names the address for private reports.

## 0.2.2

No change to your files or limits.

- Fixed: a payment on Base whose transaction hash got lost was never found again, because Base now makes blocks faster than the wallet assumed. It stayed "unconfirmed" and kept counting toward your limits. The wallet now finds it.

## 0.2.1

No change to your files or limits.

- **Works where the network's own node is blocked.** Two public stand-ins per network take over while it can't be read. With `CASHTIN_RPC_URL` or `CASHTIN_BASE_RPC_URL` set, only your nodes are asked. Both take several addresses with commas.
- An amount returns to your budget only if the first node says it was never paid, or two stand-ins agree.
- Fixed: when the chain couldn't be read, the wallet said the chain had not shown the payment. It now says that it can't read the chain. `spend` and the owner page name the network, and an unreadable balance comes with a reason.

## 0.2.0

Upgrade note: the wallet moves its files to a new encrypted vault the first time you give your passphrase. Going back to 0.1.x needs a copy of the old folder.

- **Records are encrypted.** Full addresses of calls used to sit in a readable file. A missing, changed or reordered record now stops payments instead of lowering the total.
- **Agents have their own permission.** `agent add` gives a name, limits, an end date and a token you can revoke. The passphrase no longer belongs in an MCP config.
- **The owner decides about new merchants.** New merchant, new receiving address, higher price or other network: the wallet asks and waits. An approval fits one exact call, once.
- **Freeze.** Stops new payments at once, also in processes that are already running.
- **More limits.** Per receiving address, per till and per network, next to per call, per day and per merchant. Exact to 6 decimals.
- **USDC on Base**, off until you run `network add base`.
- **Owner page.** `cashtin-wallet owner`, on your own machine only.
- **Private slips.** `slip` and `slips` open them, `share` shows chosen fields to one wallet for a limited time.
- **Backup, restore and repair.**
- A payment is settled only when the chain shows the exact transfer. An unclear result is never paid again.
- Fixed: after a broken connection, 0.1.3 and 0.1.4 could sign a second payment for the same call. An open payment from those versions now blocks it after the upgrade.

## 0.1.4

- The shops index, install link and homepage now use cashtin.app. Version 0.1.3 keeps working: the old address forwards to the new one.

## 0.1.3

- Failed calls give their cap room back. A signed payment still counts the moment the wallet signs it. Once its signature has expired, the wallet asks USDG on Robinhood Chain `authorizationState(payer, nonce)`:
  - `false`: the authorization was never used and can no longer be. The ledger marks it `released` and it stops counting toward `perDay` and `perMerchant`.
  - `true`: the ledger marks it `settled`.
- The check runs before each `call` and on `spend` / `cashtin_spend` / `cashtin_wallet`, only for expired payments of the last 24 hours, each one once. It waits 60 seconds past expiry so a last-second settlement lands first.
- It fails closed: if the chain cannot be read, nothing is released.
- Signed ledger lines now record `validBefore`. Older lines are treated as valid for the longest window (5 minutes) plus 60 seconds.
- Four new tests against a mock RPC: released, settled, unexpired left alone, RPC down releases nothing.

## 0.1.2

- A 402 offer is now checked before the wallet reads it. The wallet refuses, and signs nothing, when:
  - the `PAYMENT-REQUIRED` header is not strict base64 JSON (or is over 16 KB) and the body holds no valid offer
  - the offer says `x402Version` other than 2
  - `accepts` is empty or has more than 32 entries
  - a requirement asks for an amount of 0 or pays to the zero address
- Seven new end-to-end tests cover these cases against the mock merchant.

## 0.1.1

- First public release: CLI and MCP stdio server, spend caps checked before signing, encrypted local key.
