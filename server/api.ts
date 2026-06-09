/**
 * MantleFolio HTTP API + static frontend host.
 *
 *   GET  /health                  → liveness
 *   GET  /api/vault               → vault address, chainId, risk profile, mandate
 *   GET  /api/portfolio           → current allocation (bps) + total units, read from chain
 *   GET  /api/decisions?limit=N   → on-chain AI decision log (read from chain)
 *   POST /api/rebalance {dryRun?} → run the agent (FETCH→REASON→CLAMP), optionally
 *                                   ACT on-chain (the live "AI decision on Mantle" action)
 *
 * Reads are public + cheap. POST /api/rebalance (dryRun=false) signs an on-chain tx
 * from the agent wallet. Gated behind AGENT_WRITE_ENABLED to protect the demo wallet.
 */
import "dotenv/config";
import express from "express";
import cors from "cors";
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { decide, act, vaultAddress } from "../agent/index.js";

const PORT = Number(process.env.PORT || 8791);
const RPC = process.env.MANTLE_RPC || "https://rpc.sepolia.mantle.xyz";
const WRITE_ENABLED = process.env.AGENT_WRITE_ENABLED === "1";

const VAULT_ABI = [
  "function riskProfile() view returns (uint8)",
  "function minStableBps(uint256) view returns (uint16)",
  "function maxVolatileBps(uint256) view returns (uint16)",
  "function MAX_SHIFT_BPS() view returns (uint16)",
  "function currentAllocationBps() view returns (uint16[3])",
  "function totalUnits_() view returns (uint256)",
  "function decisionCount() view returns (uint256)",
  "function getDecision(uint256) view returns (uint64 timestamp, uint16[3] allocationBps, uint8 profile, uint16 confidenceBps, bytes32 rationaleHash, string reportURI)",
];

const ASSETS = ["USDY", "mETH", "FBTC"];
const PROFILE = ["Conservative", "Balanced", "Aggressive"];
const provider = new ethers.JsonRpcProvider(RPC, { chainId: 5003, name: "mantle-sepolia" });
const vault = new ethers.Contract(vaultAddress(), VAULT_ABI, provider);

function explorer(addr: string) { return `https://sepolia.mantlescan.xyz/address/${addr}`; }

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(new URL("../public", import.meta.url).pathname));

app.get("/health", (_req, res) => res.json({ ok: true, service: "mantlefolio", write: WRITE_ENABLED, time: Date.now() }));

app.get("/api/vault", async (_req, res) => {
  try {
    const profile = Number(await vault.riskProfile());
    res.json({
      address: vaultAddress(),
      chainId: 5003,
      network: "Mantle Sepolia",
      riskProfile: profile,
      riskProfileName: PROFILE[profile],
      mandate: {
        minStableBps: Number(await vault.minStableBps(profile)),
        maxVolatileBps: Number(await vault.maxVolatileBps(profile)),
        maxShiftBps: Number(await vault.MAX_SHIFT_BPS()),
      },
      assets: ASSETS,
      explorer: explorer(vaultAddress()),
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

app.get("/api/portfolio", async (_req, res) => {
  try {
    const alloc = (await vault.currentAllocationBps()).map(Number);
    res.json({
      allocationBps: alloc,
      allocation: ASSETS.map((a, i) => ({ asset: a, bps: alloc[i], pct: alloc[i] / 100 })),
      totalUnits: (await vault.totalUnits_()).toString(),
      decisionCount: Number(await vault.decisionCount()),
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

app.get("/api/decisions", async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20), 100);
    const total = Number(await vault.decisionCount());
    const out = [];
    for (let i = total - 1; i >= 0 && out.length < limit; i--) {
      const d = await vault.getDecision(i);
      out.push({
        id: i,
        timestamp: Number(d.timestamp),
        allocationBps: d.allocationBps.map(Number),
        riskProfile: Number(d.profile),
        confidenceBps: Number(d.confidenceBps),
        rationaleHash: d.rationaleHash,
        reportURI: d.reportURI,
      });
    }
    res.json({ total, decisions: out });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

app.post("/api/rebalance", async (req, res) => {
  try {
    const dryRun = req.body?.dryRun !== false; // default dry-run for safety
    const d = await decide(provider);
    let onchain = null;
    if (!dryRun) {
      if (!WRITE_ENABLED) return res.status(403).json({ error: "on-chain writes disabled (set AGENT_WRITE_ENABLED=1)" });
      const pk = process.env.DEPLOYER_PK;
      if (!pk) return res.status(500).json({ error: "agent wallet not configured" });
      const wallet = new ethers.Wallet(pk, provider);
      const { txHash, block, id } = await act(wallet, d);
      onchain = { txHash, block, id, txExplorer: `https://sepolia.mantlescan.xyz/tx/${txHash}` };
    }
    res.json({
      dryRun,
      brain: d.proposal.brain,
      model: d.proposal.model,
      market: d.market,
      proposalBps: d.proposal.targetBps,
      finalBps: d.finalBps,
      confidenceBps: d.confidenceBps,
      rationale: d.proposal.rationale,
      rationaleHash: d.rationaleHash,
      onchain,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

app.listen(PORT, () => {
  console.log(`MantleFolio API on :${PORT}  vault=${vaultAddress()}  write=${WRITE_ENABLED}`);
});
