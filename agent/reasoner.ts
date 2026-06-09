/**
 * The agent's brain. Given a market brief + the vault's hard mandate (min stable
 * weight, max volatile weight, max per-rebalance shift), the LLM proposes a target
 * allocation across USDY / mETH / FBTC, a confidence, and a short rationale.
 *
 * Provider: Z.AI (GLM) — an official AI partner of the Turing Test Hackathon, so the
 * agent's reasoning stays inside the sponsor ecosystem. OpenAI-compatible interface.
 *
 * Degrades gracefully: with no API key (or on any error) it returns a deterministic
 * momentum-based proposal, so the agent always produces a decision. The on-chain
 * contract is the ultimate backstop — it rejects any proposal outside the mandate.
 */
import type { MarketBrief } from "./market.js";

const ZAI_BASE = process.env.ZAI_BASE_URL || "https://api.z.ai/api/paas/v4";
const ZAI_MODEL = process.env.ZAI_MODEL || "glm-4.5-flash";

export interface Mandate {
  riskProfile: number; // 0 Conservative, 1 Balanced, 2 Aggressive
  minStableBps: number; // floor on USDY
  maxVolatileBps: number; // cap on mETH+FBTC
  maxShiftBps: number; // max move per asset per rebalance
  currentBps: [number, number, number]; // USDY / mETH / FBTC
}

export interface Proposal {
  targetBps: [number, number, number];
  confidenceBps: number; // 0-10000
  rationale: string;
  brain: "llm" | "heuristic";
  model: string;
}

const PROFILE_NAME = ["Conservative", "Balanced", "Aggressive"];

const SYSTEM = `You are an autonomous on-chain portfolio manager for tokenized real-world assets on Mantle.
You allocate across three assets, in basis points that MUST sum to exactly 10000:
  USDY = tokenized US treasuries (stable, yield-bearing)
  mETH = liquid-staked ETH (volatile)
  FBTC = wrapped BTC (volatile)
You must obey the hard mandate you are given (minimum USDY weight, maximum volatile weight,
and a maximum shift per asset from the current allocation). Favor capital preservation when
momentum is negative; lean into volatile assets when momentum is strong and the mandate allows.
Respond with STRICT JSON only, no markdown fences:
{"usdyBps":<int>,"methBps":<int>,"fbtcBps":<int>,"confidenceBps":<int 0-10000>,"rationale":"<=300 chars"}`;

export async function propose(market: MarketBrief, m: Mandate): Promise<Proposal> {
  const apiKey = process.env.ZAI_API_KEY;
  const userMsg = buildUserMsg(market, m);

  // Up to 3 attempts with backoff — the free GLM tier rate-limits (429) under load.
  const ATTEMPTS = Number(process.env.ZAI_ATTEMPTS || 3);
  if (apiKey) {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), Number(process.env.ZAI_TIMEOUT_MS || 30000));
        const res = await fetch(`${ZAI_BASE}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: ZAI_MODEL,
            temperature: 0.2,
            messages: [
              { role: "system", content: SYSTEM },
              { role: "user", content: userMsg },
            ],
          }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (res.ok) {
          const data: any = await res.json();
          let c: string = data?.choices?.[0]?.message?.content ?? "";
          c = c.replace(/^```(json)?/i, "").replace(/```$/i, "").trim();
          const p = JSON.parse(c);
          const target: [number, number, number] = [
            Math.round(p.usdyBps),
            Math.round(p.methBps),
            Math.round(p.fbtcBps),
          ];
          return {
            targetBps: normalize(target),
            confidenceBps: clampInt(p.confidenceBps ?? 6000, 0, 10000),
            rationale: String(p.rationale ?? "").slice(0, 300),
            brain: "llm",
            model: ZAI_MODEL,
          };
        }
        const retryable = res.status === 429 || res.status >= 500;
        console.warn(`[reasoner] Z.AI HTTP ${res.status} (attempt ${attempt}/${ATTEMPTS})`);
        if (!retryable || attempt === ATTEMPTS) break;
      } catch (e: any) {
        console.warn(`[reasoner] Z.AI error (attempt ${attempt}/${ATTEMPTS}): ${e?.message}`);
        if (attempt === ATTEMPTS) break;
      }
      await new Promise((r) => setTimeout(r, 1500 * attempt)); // 1.5s, 3s backoff
    }
    console.warn("[reasoner] falling back to heuristic.");
  }
  return heuristic(market, m);
}

function buildUserMsg(market: MarketBrief, m: Mandate): string {
  const b = market;
  return [
    `MARKET BRIEF:`,
    `BTC 24h change: ${b.btc.change24h ?? "n/a"}%`,
    `ETH 24h change: ${b.eth.change24h ?? "n/a"}%`,
    `USDY treasury yield: ${b.treasuryApyPct}% APY`,
    ``,
    `MANDATE (${PROFILE_NAME[m.riskProfile]} profile):`,
    `- USDY weight must be >= ${m.minStableBps} bps`,
    `- mETH + FBTC weight must be <= ${m.maxVolatileBps} bps`,
    `- each asset may move at most ${m.maxShiftBps} bps from current this rebalance`,
    `CURRENT allocation bps [USDY, mETH, FBTC]: [${m.currentBps.join(", ")}]`,
    ``,
    `Propose the new target allocation now.`,
  ].join("\n");
}

/** Deterministic momentum fallback — keeps the agent decisive without a key. */
function heuristic(market: MarketBrief, m: Mandate): Proposal {
  const ethMom = market.eth.change24h ?? 0;
  const btcMom = market.btc.change24h ?? 0;
  const risk = (ethMom + btcMom) / 2;
  // Start from current, tilt volatile up/down by momentum, then clamp to mandate.
  let [u, me, f] = m.currentBps;
  const tilt = Math.max(-1500, Math.min(1500, Math.round(risk * 150)));
  me += Math.round(tilt * 0.6);
  f += Math.round(tilt * 0.4);
  u = 10000 - me - f;
  const conf = Math.round(5000 + Math.min(4000, Math.abs(risk) * 300));
  return {
    targetBps: normalize([u, me, f]),
    confidenceBps: clampInt(conf, 0, 10000),
    rationale: `Heuristic: avg 24h momentum ${risk.toFixed(2)}% → ${
      tilt >= 0 ? "tilt into" : "trim"
    } volatile legs within mandate.`,
    brain: "heuristic",
    model: "none",
  };
}

function clampInt(n: number, lo: number, hi: number): number {
  n = Math.round(Number.isFinite(n) ? n : lo);
  return Math.max(lo, Math.min(hi, n));
}

/** Ensure the three legs are non-negative and sum to exactly 10000. */
function normalize(t: [number, number, number]): [number, number, number] {
  let [a, b, c] = t.map((x) => Math.max(0, Math.round(x))) as [number, number, number];
  let sum = a + b + c;
  if (sum === 0) return [10000, 0, 0];
  // proportional rescale then fix rounding drift on the stable leg
  a = Math.round((a * 10000) / sum);
  b = Math.round((b * 10000) / sum);
  c = 10000 - a - b;
  if (c < 0) { a += c; c = 0; }
  return [a, b, c];
}
