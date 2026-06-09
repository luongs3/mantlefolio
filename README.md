# MantleFolio — Autonomous AI RWA Portfolio on Mantle

**An autonomous AI agent that manages a tokenized real-world-asset (RWA) portfolio on Mantle — and records every allocation decision permanently on-chain.**

Point MantleFolio at a vault of tokenized treasuries, staked ETH, and wrapped BTC. An AI agent reads a live market brief, decides a new target allocation **within a hard on-chain mandate the contract itself enforces**, executes the rebalance, and writes the decision (allocation, confidence, and a hash of its full reasoning) to an immutable log on Mantle Sepolia. The result is the first AI RWA manager whose every decision is verifiable, queryable, and tamper-proof on-chain.

- **Live demo:** http://31.220.75.26:8791/
- **Track:** AI × RWA · also targeting the **20 Project Deployment Award**
- Built for the **Mantle Turing Test Hackathon 2026**

---

## Why this is a real AI agent, not "AI" in a README

The agent runs a genuine four-step autonomous loop:

```
FETCH   → live market brief (BTC/ETH 24h momentum vs USDY treasury yield, via CoinGecko)
REASON  → an LLM (Z.AI GLM, an official hackathon AI partner) proposes a target
          allocation + confidence + rationale, given the vault's on-chain mandate
CLAMP   → the proposal is projected into the feasible region (min-stable / max-volatile /
          max-shift) so the agent never submits a reverting transaction
ACT     → the agent wallet signs FolioVault.rebalance(...) on Mantle Sepolia, which
          executes the trade AND records the decision in an on-chain log
```

If the LLM is unavailable (the free GLM tier rate-limits), the agent degrades gracefully to a deterministic momentum strategy — it is **never blocked from making a decision**, and the on-chain contract is the ultimate backstop: it rejects any allocation outside the mandate, so even a misbehaving model cannot exceed its risk budget.

**The on-chain AI function:** `rebalance(uint16[3] targetBps, uint16 confidenceBps, bytes32 rationaleHash, string reportURI)` — the agent calls it after every decision. This satisfies the "AI inference result written on-chain" requirement directly: an autonomous agent makes a decision and records it immutably on Mantle.

---

## Deployed on Mantle Sepolia (chainId 5003) — all verified ✅

| Contract | Address | |
| :--- | :--- | :--- |
| **FolioVault** (AI-managed vault + decision log) | `0x78EF75805de06E00E7F27F6D9Dc4235004A4Fb65` | [explorer ↗](https://sepolia.mantlescan.xyz/address/0x78EF75805de06E00E7F27F6D9Dc4235004A4Fb65#code) |
| **USDY** (tokenized US treasuries) | `0xE4b0bf87F9039A6f18d198b0385985A59185Bde0` | [explorer ↗](https://sepolia.mantlescan.xyz/address/0xE4b0bf87F9039A6f18d198b0385985A59185Bde0#code) |
| **mETH** (liquid-staked ETH) | `0x156DC0c90d35226Df8968352765B6F5A72D48561` | [explorer ↗](https://sepolia.mantlescan.xyz/address/0x156DC0c90d35226Df8968352765B6F5A72D48561#code) |
| **FBTC** (wrapped BTC) | `0xbBfdA5b687D4EA4cA6AD9e390a3a53317B2BBC36` | [explorer ↗](https://sepolia.mantlescan.xyz/address/0xbBfdA5b687D4EA4cA6AD9e390a3a53317B2BBC36#code) |

Agent wallet: `0x3cFAb06532aA3f09d4C44EfBd14fbb319ed7BaAd`

---

## The contract polices the AI

`FolioVault` doesn't trust the agent — it enforces a hard mandate in Solidity. For each risk profile (Conservative / Balanced / Aggressive) the contract caps:

- a **minimum stable weight** (USDY floor),
- a **maximum volatile weight** (mETH + FBTC ceiling), and
- a **maximum shift per asset per rebalance** (no whipsawing the book).

Any `rebalance` that violates the mandate reverts. The AI has autonomy *inside* a provable risk budget — the on-chain equivalent of an investment policy statement.

Every decision is stored as a `Decision { timestamp, allocationBps[3], riskProfile, confidenceBps, rationaleHash, reportURI }` and emitted as a `DecisionExecuted` event for cheap indexing. `rationaleHash` is the keccak256 of the agent's full reasoning report, so the off-chain rationale is tamper-evidently bound to the on-chain action.

---

## Architecture

```
agent/
  market.ts     FETCH  — live market brief (CoinGecko, graceful fallback)
  reasoner.ts   REASON — Z.AI GLM proposal (+ deterministic heuristic fallback)
  clamp.ts      CLAMP  — project proposal into the on-chain mandate
  index.ts      orchestrator: FETCH → REASON → CLAMP → ACT (signs rebalance)
contracts/
  FolioVault.sol  AI-managed vault, mandate enforcement, immutable decision log
  MockRWA.sol     minimal ERC-20 standing in for a Mantle RWA asset
server/api.ts     Express: read portfolio/decisions from chain + POST /api/rebalance
public/index.html dashboard: live allocation, on-chain decision log, run-agent button
test/run.ts       offline tests: clamp invariants + live proposal path
```

On mainnet the vault's `_applyAllocation` would route through a Mantle DEX (Merchant Moe / Agni); on testnet it mints/burns USD-value units of the mock RWA tokens so the allocation is fully on-chain and verifiable.

---

## Run it

```bash
npm install

# 1. compile (pure solc — avoids hardhat's native binary)
node scripts/compile.mjs          # runs=200 build/
node scripts/compile-deploy.mjs   # runs=1   build-min/ (deploy-optimized)

# 2. deploy + wire + seed on Mantle Sepolia (needs DEPLOYER_PK funded with testnet MNT)
node --env-file=.env scripts/deploy-final.mjs

# 3. verify source on the explorer (Etherscan V2 multichain, chainid 5003)
node --env-file=.env scripts/verify.mjs

# 4. run the agent once (decide + write on-chain)
node --env-file=.env node_modules/.bin/tsx agent/index.ts
node --env-file=.env node_modules/.bin/tsx agent/index.ts --dry-run   # decide only

# 5. serve the dashboard + API
node --env-file=.env node_modules/.bin/tsx server/api.ts   # http://localhost:8791

# tests
node --env-file=.env node_modules/.bin/tsx test/run.ts
```

`.env` keys: `DEPLOYER_PK`, `DEPLOYER_ADDRESS`, `ZAI_API_KEY` (optional — enables the LLM brain), `ETHERSCAN_API_KEY` (for verification), `PORT`, `AGENT_WRITE_ENABLED=1` (allow on-chain writes from the API).

---

## API

| Endpoint | Description |
| :--- | :--- |
| `GET /api/vault` | vault address, risk profile, mandate |
| `GET /api/portfolio` | current allocation (bps) + total units, read from chain |
| `GET /api/decisions?limit=N` | the on-chain AI decision log |
| `POST /api/rebalance {"dryRun":true\|false}` | run the agent; `dryRun:false` writes the decision on-chain |

---

## Tech stack

Mantle Sepolia · Solidity 0.8.28 (custom errors, optimizer) · ethers v6 · TypeScript / Node 20 · Express · Z.AI GLM (glm-4.5-flash) · CoinGecko market data.

## License

MIT
