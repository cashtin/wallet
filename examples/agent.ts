// The whole x402 round trip in one file: quote, limit, sign, slip. Uses a throwaway key and a pretend shop.
// Run: node examples/agent.ts (Node 22.18 or newer runs TypeScript directly)
// For real payments use the wallet. It also keeps a 24-hour budget and never pays twice; this example does neither.
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseUnits, toHex } from "viem";
import { DOMAIN, openShop, TERMS, TYPES } from "./shop.ts";

const agent = privateKeyToAccount(generatePrivateKey());
const shop = await openShop();

async function buy(limit: string) {
  // 1. Ask without paying. The answer is the price.
  const first = await fetch(shop.url);
  const quote = JSON.parse(Buffer.from(first.headers.get("payment-required")!, "base64").toString());

  // 2. Take only an offer you know: version, scheme, chain and token contract. A name proves nothing.
  const offer = quote.x402Version === 2 && quote.accepts.find((o: typeof TERMS) => o.scheme === "exact" && o.network === "eip155:4663" && o.asset.toLowerCase() === TERMS.asset.toLowerCase());
  if (!offer) return "No offer I can pay. Nothing signed.";

  // 3. Check the limit before the signature, in whole units, never in floating point.
  if (BigInt(offer.amount) > parseUnits(limit, 6)) return `${Number(offer.amount) / 1e6} USDG is above ${limit}. Nothing signed.`;

  // 4. Sign exactly this amount to exactly this address, for two minutes.
  const authorization = { from: agent.address, to: offer.payTo, value: offer.amount, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 120), nonce: toHex(crypto.getRandomValues(new Uint8Array(32))) };
  const message = { ...authorization, value: BigInt(authorization.value), validAfter: 0n, validBefore: BigInt(authorization.validBefore) };
  const signature = await agent.signTypedData({ domain: DOMAIN, types: TYPES, primaryType: "TransferWithAuthorization", message });
  const paid = await fetch(shop.url, { headers: { "payment-signature": Buffer.from(JSON.stringify({ x402Version: 2, accepted: offer, payload: { signature, authorization } })).toString("base64") } });

  // 5. The answer and the slip. A good answer doesn't prove a payment; only the chain does.
  const slip = JSON.parse(Buffer.from(paid.headers.get("cashtin-receipt")!, "base64").toString());
  return { answer: await paid.json(), slip };
}

console.log("limit 0.005:", await buy("0.005"));
console.log("limit 0.05: ", await buy("0.05"));
shop.close();
