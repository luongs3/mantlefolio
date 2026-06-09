/**
 * MantleFolio agent — the autonomous rebalance loop.
 *
 *   FETCH   → pull a live market brief (BTC/ETH momentum vs treasury yield)
 *   REASON  → Z.AI GLM proposes a target RWA allocation + confidence + rationale
 *   CLAMP   → project the proposal into the on-chain mandate (no reverting txs)
 *   ACT     → sign & send FolioVault.rebalance(...) on Mantle Sepolia, executing
 *             AND permanently recording the AI's decision on-chain
 *
 * Usage:
 *   tsx agent/index.ts            # decide + write on-chain
 *   tsx agent/index.ts --dry-run  # decide + print, no on-chain write
 *
 * Env (.env): DEPLOYER_PK (agent wallet), MANTLE_RPC, ZAI_API_KEY (optional),
 *             VAULT_ADDRESS (defaults to deployment.json).
 */
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { fetchMarket, briefToText, type MarketBrief } from "./market.js";
import { propose, type Mandate, type Proposal } from "./reasoner.js";
import { clampToMandate, withinMandate } from "./clamp.js";

const RPC = process.env.MANTLE_RPC || "https://rpc.sepolia.mantle.xyz";

const VAULT_ABI = [
  "function riskProfile() view returns (uint8)",
  "function minStableBps(uint256) view returns (uint16)",
  "function maxVolatileBps(uint256) view returns (uint16)",
  "function MAX_SHIFT_BPS() view returns (uint16)",
  "function currentAllocationBps() view returns (uint16[3])",
  "function decisionCount() view returns (uint256)",
  "function totalUnits_() view returns (uint256)",
  "function rebalance(uint16[3] targetBps, uint16 confidenceBps, bytes32 rationaleHash, string reportURI) external",
];

export function vaultAddress(): string {
  if (process.env.VAULT_ADDRESS) return process.env.VAULT_ADDRESS;
  const dep = JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url), "utf8"));
  return dep.contracts.FolioVault;
}

export interface AgentDecision {
  market: MarketBrief;
  mandate: Mandate;
  proposal: Proposal;
  finalBps: [number, number, number];
  confidenceBps: number;
  rationaleHash: string;
  reportURI: string;
  report: object;
}

export async function decide(provider: ethers.Provider): Promise<AgentDecision> {
  const vault = new ethers.Contract(vaultAddress(), VAULT_ABI, provider);

  // 0. read on-chain mandate + state
  const profile = Number(await vault.riskProfile());
  const mandate: Mandate = {
    riskProfile: profile,
    minStableBps: Number(await vault.minStableBps(profile)),
    maxVolatileBps: Number(await vault.maxVolatileBps(profile)),
    maxShiftBps: Number(await vault.MAX_SHIFT_BPS()),
    currentBps: (await vault.currentAllocationBps()).map(Number) as [number, number, number],
  };

  // 1. FETCH
  console.log("[1/4 FETCH] market brief…");
  const market = await fetchMarket();
  console.log(briefToText(market).split("\n").map((l) => "  " + l).join("\n"));

  // 2. REASON
  console.log("[2/4 REASON] proposing allocation…");
  const proposal = await propose(market, mandate);
  console.log(`  brain=${proposal.brain} model=${proposal.model} target=${JSON.stringify(proposal.targetBps)} conf=${proposal.confidenceBps}`);

  // 3. CLAMP
  const finalBps = clampToMandate(proposal.targetBps, mandate);
  console.log(`[3/4 CLAMP] final=${JSON.stringify(finalBps)} withinMandate=${withinMandate(finalBps, mandate)}`);

  const report = {
    vault: vaultAddress(),
    asOf: new Date().toISOString(),
    market,
    mandate,
    proposalBps: proposal.targetBps,
    finalBps,
    confidenceBps: proposal.confidenceBps,
    brain: proposal.brain,
    model: proposal.model,
    rationale: proposal.rationale,
  };
  const rationaleHash = ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(report)));
  const reportURI = `mantlefolio://${vaultAddress()}/${Date.now()}`;

  return { market, mandate, proposal, finalBps, confidenceBps: proposal.confidenceBps, rationaleHash, reportURI, report };
}

/** ACT — execute + record the decision on-chain. */
export async function act(
  wallet: ethers.Wallet,
  d: AgentDecision,
): Promise<{ txHash: string; block: number; id: number }> {
  const vault = new ethers.Contract(vaultAddress(), VAULT_ABI, wallet);
  console.log(`[4/4 ACT] rebalance via ${await wallet.getAddress()}…`);
  const tx = await vault.rebalance(d.finalBps, d.confidenceBps, d.rationaleHash, d.reportURI, {
    gasPrice: ethers.parseUnits("50", "gwei"),
    gasLimit: 350000,
    type: 0,
  });
  const rcpt = await tx.wait();
  const id = Number(await vault.decisionCount()) - 1;
  console.log(`  tx: ${tx.hash} (block ${rcpt.blockNumber}), decision id=${id}`);
  return { txHash: tx.hash, block: rcpt.blockNumber, id };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const dryRun = process.argv.includes("--dry-run");
  const provider = new ethers.JsonRpcProvider(RPC, { chainId: 5003, name: "mantle-sepolia" });
  decide(provider)
    .then(async (d) => {
      console.log("\n=== DECISION ===");
      console.log(JSON.stringify(d.report, null, 2));
      console.log("rationaleHash:", d.rationaleHash);
      if (dryRun) { console.log("\n(dry-run: not writing on-chain)"); return; }
      const pk = process.env.DEPLOYER_PK;
      if (!pk) throw new Error("DEPLOYER_PK not set");
      const wallet = new ethers.Wallet(pk, provider);
      const { txHash } = await act(wallet, d);
      console.log(`\nRecorded on-chain. tx=${txHash}`);
      console.log(`Explorer: https://sepolia.mantlescan.xyz/tx/${txHash}`);
    })
    .catch((e) => { console.error("ERROR:", e.message); process.exit(1); });
}
