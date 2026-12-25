// Amounts in base units of a 6-decimal dollar token (USDG, USDC). No Node imports: the website's demo uses this file too.

/** "0.05" -> 50000n. Up to 6 decimals, no sign, no exponent. */
export function parseUsdg(v: string): bigint {
  const s = String(v).trim();
  if (!/^\d{1,15}(\.\d{1,6})?$/.test(s)) throw new Error(`"${v}" is not a USDG amount (use a plain number like 0.05, at most 6 decimals).`);
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * 10n ** 6n + BigInt(frac.padEnd(6, "0"));
}

/** 50000n -> "0.05" */
export function formatUsdg(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 1_000_000n;
  const frac = (a % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}
