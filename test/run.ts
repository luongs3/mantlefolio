/**
 * Offline test of the agent's decision logic (no chain needed):
 *   - market fetch (graceful)
 *   - Z.AI / heuristic proposal
 *   - mandate clamp produces a valid, in-bounds allocation across many scenarios
 */
import { fetchMarket, briefToText } from "../agent/market.js";
import { propose, type Mandate } from "../agent/reasoner.js";
import { clampToMandate, withinMandate } from "../agent/clamp.js";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => (c ? (pass++, console.log("  ✅ " + m)) : (fail++, console.log("  ❌ " + m)));

const MANDATES: Mandate[] = [
  { riskProfile: 0, minStableBps: 6000, maxVolatileBps: 4000, maxShiftBps: 3000, currentBps: [6000, 2500, 1500] },
  { riskProfile: 1, minStableBps: 3000, maxVolatileBps: 7000, maxShiftBps: 3000, currentBps: [5000, 3000, 2000] },
  { riskProfile: 2, minStableBps: 1000, maxVolatileBps: 9000, maxShiftBps: 3000, currentBps: [3000, 4000, 3000] },
];

// 1) clamp invariants over random proposals
console.log("clamp invariants (300 random proposals × 3 mandates):");
let clampFails = 0;
for (const m of MANDATES) {
  for (let i = 0; i < 100; i++) {
    const raw: [number, number, number] = [rand(), rand(), rand()] as any;
    const c = clampToMandate(raw, m);
    if (!withinMandate(c, m)) {
      clampFails++;
      if (clampFails <= 3) console.log(`     break: mandate=${m.riskProfile} raw=${raw} -> ${c}`);
    }
  }
}
ok(clampFails === 0, `all clamped allocations satisfy mandate (failures: ${clampFails})`);

// 2) sum-to-10000 invariant
let sumFails = 0;
for (const m of MANDATES)
  for (let i = 0; i < 100; i++) {
    const c = clampToMandate([rand(), rand(), rand()] as any, m);
    if (c[0] + c[1] + c[2] !== 10000) sumFails++;
  }
ok(sumFails === 0, `all clamped allocations sum to 10000 (failures: ${sumFails})`);

// 3) live proposal path (uses Z.AI key if present, else heuristic)
console.log("\nlive proposal (market + brain):");
const market = await fetchMarket();
console.log(briefToText(market).split("\n").map((l) => "   " + l).join("\n"));
for (const m of MANDATES) {
  const p = await propose(market, m);
  const c = clampToMandate(p.targetBps, m);
  ok(withinMandate(c, m), `profile ${m.riskProfile}: brain=${p.brain} target=${JSON.stringify(p.targetBps)} -> final=${JSON.stringify(c)} conf=${p.confidenceBps}`);
}

function rand() { return Math.floor(Math.random() * 11000) - 500; } // include out-of-range

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
