// Final resume deploy — trimmed (build-min, runs=1) FolioVault, legacy gas, tight
// gasLimit so the node reserve (≈2× gasPrice on Mantle Sepolia) fits the balance.
// Reuses the 3 already-deployed MockRWA tokens. Reports precise shortfall if funds
// run out mid-sequence.
//   node --env-file=.env scripts/deploy-final.mjs
import { ethers } from "ethers";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const provider = new ethers.JsonRpcProvider("https://rpc.sepolia.mantle.xyz", { chainId: 5003, name: "mantle-sepolia" });
const wallet = new ethers.Wallet(process.env.DEPLOYER_PK, provider);
const load = (dir, n) => JSON.parse(fs.readFileSync(path.join(root, dir, `${n}.json`), "utf8"));
const MockRWA = load("build", "MockRWA");
const FolioVault = load("build-min", "FolioVault"); // runs=1 trimmed build

const TOKENS = {
  USDY: "0xE4b0bf87F9039A6f18d198b0385985A59185Bde0",
  mETH: "0x156DC0c90d35226Df8968352765B6F5A72D48561",
  FBTC: "0xbBfdA5b687D4EA4cA6AD9e390a3a53317B2BBC36",
};
const GP = { gasPrice: ethers.parseUnits("50", "gwei"), type: 0 };
const bal = async () => provider.getBalance(await wallet.getAddress());

async function send(txPromise, label) {
  const tx = await txPromise;
  const r = await tx.wait();
  console.log(`  ${label}: ${tx.hash} gasUsed=${r.gasUsed}`);
  return r;
}

const STATE = path.join(root, "deploy-state.json");
function saveState(s) { fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); }
function readState() { return fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {}; }

async function main() {
  const addr = await wallet.getAddress();
  const state = readState();
  console.log("Deployer:", addr, "balance:", ethers.formatEther(await bal()), "MNT");

  let vaultAddr = state.FolioVault;
  if (!vaultAddr || (await provider.getCode(vaultAddr)) === "0x") {
    console.log("Deploying FolioVault (trimmed)…");
    const iface = new ethers.Interface(FolioVault.abi);
    const data = ethers.concat([FolioVault.bytecode, iface.encodeDeploy([TOKENS.USDY, TOKENS.mETH, TOKENS.FBTC])]);
    const tx = await wallet.sendTransaction({ data, gasLimit: 1_700_000, ...GP });
    console.log("  deploy tx:", tx.hash);
    const rcpt = await tx.wait();
    vaultAddr = rcpt.contractAddress;
    console.log("  FolioVault →", vaultAddr, "gasUsed=", rcpt.gasUsed.toString());
    state.FolioVault = vaultAddr; saveState(state);
  } else {
    console.log("FolioVault already deployed:", vaultAddr);
  }
  const vault = new ethers.Contract(vaultAddr, FolioVault.abi, wallet);

  // Wiring steps — each guarded; if funds run out, report exact shortfall and stop.
  const steps = [];
  for (const [name, a] of Object.entries(TOKENS)) {
    const t = new ethers.Contract(a, MockRWA.abi, wallet);
    steps.push([`xfer-${name}`, () => t.transferOwnership(vaultAddr, { gasLimit: 70000, ...GP }), async () => (await t.owner()).toLowerCase() === vaultAddr.toLowerCase()]);
  }
  const AGENT = process.env.AGENT_ADDRESS || addr;
  steps.push(["setAgent", () => vault.setAgent(AGENT, { gasLimit: 70000, ...GP }), async () => (await vault.agent()).toLowerCase() === AGENT.toLowerCase()]);
  steps.push(["seed", () => vault.seed(100000n, [5000, 3000, 2000], { gasLimit: 450000, ...GP }), async () => (await vault.decisionCount()) > 0n]);

  for (const [label, run, check] of steps) {
    if (await check()) { console.log(`  ${label}: already done, skip`); continue; }
    try {
      await send(run(), label);
    } catch (e) {
      const msg = e.shortMessage || e.message || String(e);
      console.log(`  ${label} FAILED: ${msg}`);
      console.log(`  remaining balance: ${ethers.formatEther(await bal())} MNT`);
      console.log(`  >>> NEED TOP-UP to finish wiring. Re-run this script after funding ${addr}.`);
      saveState(state);
      writeDeployment(addr, AGENT, vaultAddr, false);
      process.exit(2);
    }
    // refresh nonce in case of skips
  }

  const alloc = (await vault.currentAllocationBps()).map(Number);
  console.log("  current allocation bps:", alloc, "decisions:", (await vault.decisionCount()).toString());
  writeDeployment(addr, AGENT, vaultAddr, true);
  console.log("Balance after:", ethers.formatEther(await bal()), "MNT");
  console.log("COMPLETE ✅");
}

function writeDeployment(addr, AGENT, vaultAddr, complete) {
  const info = {
    network: "mantleSepolia", chainId: 5003, deployer: addr, agent: AGENT, complete,
    deployedAt: new Date().toISOString(),
    contracts: { FolioVault: vaultAddr, ...TOKENS },
    explorer: {
      FolioVault: `https://sepolia.mantlescan.xyz/address/${vaultAddr}`,
      USDY: `https://sepolia.mantlescan.xyz/address/${TOKENS.USDY}`,
      mETH: `https://sepolia.mantlescan.xyz/address/${TOKENS.mETH}`,
      FBTC: `https://sepolia.mantlescan.xyz/address/${TOKENS.FBTC}`,
    },
  };
  fs.writeFileSync(path.join(root, "deployment.json"), JSON.stringify(info, null, 2));
  console.log("Wrote deployment.json (complete=" + complete + ")");
}
main().catch((e) => { console.error(e.shortMessage || e.message || e); process.exit(1); });
