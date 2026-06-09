/**
 * Mandate clamp. The on-chain FolioVault rejects any rebalance that breaks the
 * mandate (min stable / max volatile / max shift). To avoid wasting gas on a
 * reverting tx, the agent pre-projects its proposal into the feasible region here
 * — the contract remains the source of truth, this just keeps the agent polite.
 */
import type { Mandate } from "./reasoner.js";

export function clampToMandate(
  target: [number, number, number],
  m: Mandate,
): [number, number, number] {
  const BPS = 10000;
  let [u, me, f] = target.map((x) => Math.max(0, Math.round(x))) as [number, number, number];

  // 1) max-shift per asset relative to current
  const [cu, cme, cf] = m.currentBps;
  const limit = (cur: number, want: number) =>
    Math.max(cur - m.maxShiftBps, Math.min(cur + m.maxShiftBps, want));
  u = limit(cu, u);
  me = limit(cme, me);
  f = limit(cf, f);

  // 2) normalize to sum 10000 (adjust volatile legs, keep within shift)
  let sum = u + me + f;
  if (sum !== BPS) {
    const diff = BPS - sum;
    f += diff; // absorb drift on FBTC, then re-limit
    f = Math.max(0, limit(cf, f));
    sum = u + me + f;
    if (sum !== BPS) me += BPS - sum; // final drift to mETH
  }

  // 3) enforce min stable (raise USDY, pull from the larger volatile leg)
  if (u < m.minStableBps) {
    let need = m.minStableBps - u;
    const takeF = Math.min(need, f);
    f -= takeF; need -= takeF;
    const takeM = Math.min(need, me);
    me -= takeM; need -= takeM;
    u = BPS - me - f;
  }

  // 4) enforce max volatile (trim volatile, push into USDY)
  if (me + f > m.maxVolatileBps) {
    let over = me + f - m.maxVolatileBps;
    const cutF = Math.min(over, f);
    f -= cutF; over -= cutF;
    const cutM = Math.min(over, me);
    me -= cutM; over -= cutM;
    u = BPS - me - f;
  }

  u = Math.max(0, u); me = Math.max(0, me); f = Math.max(0, f);
  // final exact-sum guard
  const drift = BPS - (u + me + f);
  u += drift;
  return [u, me, f];
}

export function withinMandate(t: [number, number, number], m: Mandate): boolean {
  const [u, me, f] = t;
  if (u + me + f !== 10000) return false;
  if (u < m.minStableBps) return false;
  if (me + f > m.maxVolatileBps) return false;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(t[i] - m.currentBps[i]) > m.maxShiftBps) return false;
  }
  return true;
}
