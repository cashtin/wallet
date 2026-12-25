// A pretend shop for the example: quotes a price over x402, checks the signature, hands out a slip. Moves no money.
import { createServer } from "node:http";
import { recoverTypedDataAddress, type Hex } from "viem";

export const TERMS = {
  scheme: "exact", network: "eip155:4663", amount: "10000", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 120,
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", extra: { name: "Global Dollar", version: "1" },
} as const;

export const TYPES = { TransferWithAuthorization: [
  { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
] } as const;

export const DOMAIN = { name: TERMS.extra.name, version: TERMS.extra.version, chainId: 4663, verifyingContract: TERMS.asset } as const;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");

export function openShop(): Promise<{ url: string; close: () => void }> {
  const server = createServer(async (req, res) => {
    const header = req.headers["payment-signature"];
    if (typeof header !== "string") {
      res.writeHead(402, { "payment-required": b64({ x402Version: 2, resource: { url: req.url }, accepts: [TERMS] }) });
      return res.end();
    }
    const { signature, authorization: a } = JSON.parse(Buffer.from(header, "base64").toString()).payload;
    const signer = await recoverTypedDataAddress({ domain: DOMAIN, types: TYPES, primaryType: "TransferWithAuthorization", signature: signature as Hex, message: a });
    const ok = signer === a.from && a.to === TERMS.payTo && a.value === TERMS.amount && Number(a.validBefore) > Date.now() / 1000;
    if (!ok) return res.writeHead(402).end();
    // A real shop asks a facilitator to settle here and reads the chain. This one only says what it checked.
    const slip = { payer: signer, amount: a.value, network: TERMS.network, payment: { state: "simulated" } };
    res.writeHead(200, { "content-type": "application/json", "cashtin-receipt": b64(slip) }).end(JSON.stringify({ forecast: "Rain, 18 degrees" }));
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/weather`, close: () => server.close() })));
}
