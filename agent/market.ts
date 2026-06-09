/**
 * Market context fetcher. Pulls a small, real market signal the AI agent reasons
 * over before deciding the RWA allocation. Degrades gracefully: if the upstream
 * feed is unreachable, returns a neutral brief so the agent is never blocked.
 *
 * Assets in scope map to the vault's three RWA legs:
 *   USDY  → tokenized US treasuries (the stable, yield leg)
 *   mETH  → liquid-staked ETH       (volatile)
 *   FBTC  → wrapped BTC             (volatile)
 */
export interface MarketBrief {
  source: string;
  asOf: string;
  btc: { price: number | null; change24h: number | null };
  eth: { price: number | null; change24h: number | null };
  treasuryApyPct: number; // USDY reference yield (relatively stable)
  note: string;
}

const COINGECKO =
  "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd&include_24hr_change=true";

export async function fetchMarket(): Promise<MarketBrief> {
  const base: MarketBrief = {
    source: "neutral-fallback",
    asOf: new Date().toISOString(),
    btc: { price: null, change24h: null },
    eth: { price: null, change24h: null },
    treasuryApyPct: 4.8,
    note: "Upstream price feed unavailable — agent reasons on a neutral brief.",
  };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(COINGECKO, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return base;
    const d: any = await res.json();
    return {
      source: "coingecko",
      asOf: new Date().toISOString(),
      btc: { price: d.bitcoin?.usd ?? null, change24h: d.bitcoin?.usd_24h_change ?? null },
      eth: { price: d.ethereum?.usd ?? null, change24h: d.ethereum?.usd_24h_change ?? null },
      treasuryApyPct: 4.8,
      note: "Live BTC/ETH 24h momentum vs a stable ~4.8% treasury yield (USDY).",
    };
  } catch {
    return base;
  }
}

export function briefToText(m: MarketBrief): string {
  const f = (n: number | null, d = 2) => (n == null ? "n/a" : n.toFixed(d));
  return [
    `As of ${m.asOf} (source: ${m.source})`,
    `BTC: $${f(m.btc.price, 0)} (24h ${f(m.btc.change24h)}%)`,
    `ETH: $${f(m.eth.price, 0)} (24h ${f(m.eth.change24h)}%)`,
    `USDY reference treasury yield: ${f(m.treasuryApyPct)}% APY (stable)`,
    m.note,
  ].join("\n");
}
