// Verify FolioVault + 3 MockRWA tokens on Mantle Sepolia via Etherscan V2 multichain
// (mantlescan is Etherscan-powered; chainid 5003). hardhat-verify can't run here
// because hardhat's native binary SIGBUSes in this sandbox.
//   node --env-file=.env scripts/verify.mjs
import { ethers } from "ethers";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://api.etherscan.io/v2/api";
const CHAINID = "5003";
const KEY = process.env.ETHERSCAN_API_KEY;
const COMPILER = "v0.8.28+commit.7893614a";
const dep = JSON.parse(fs.readFileSync(path.join(root, "deployment.json"), "utf8"));

const abi = ethers.AbiCoder.defaultAbiCoder();
const T = dep.contracts;

// [address, standardInputFile, "File.sol:Contract", constructorArgsHex]
// contractname prefix MUST match the source key used at COMPILE time (bare filenames),
// or the metadata hash won't match and Etherscan returns a generic "Error!".
const JOBS = [
  [T.FolioVault, "build-min/standard-input.json", "FolioVault.sol:FolioVault",
    abi.encode(["address", "address", "address"], [T.USDY, T.mETH, T.FBTC]).slice(2)],
  [T.USDY, "build/standard-input.json", "MockRWA.sol:MockRWA",
    abi.encode(["string", "string"], ["Tokenized US Treasury", "USDY"]).slice(2)],
  [T.mETH, "build/standard-input.json", "MockRWA.sol:MockRWA",
    abi.encode(["string", "string"], ["Mantle Staked ETH", "mETH"]).slice(2)],
  [T.FBTC, "build/standard-input.json", "MockRWA.sol:MockRWA",
    abi.encode(["string", "string"], ["Wrapped BTC", "FBTC"]).slice(2)],
];

function loadInput(file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

async function post(params) {
  const body = new URLSearchParams(params);
  const res = await fetch(`${API}?chainid=${CHAINID}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return res.json();
}

async function verifyOne([address, inputFile, contractname, ctorHex]) {
  console.log(`\nVerifying ${contractname.split(":")[1]} @ ${address}…`);
  const submit = await post({
    chainid: CHAINID,
    module: "contract",
    action: "verifysourcecode",
    apikey: KEY,
    contractaddress: address,
    codeformat: "solidity-standard-json-input",
    sourceCode: loadInput(inputFile),
    contractname,
    compilerversion: COMPILER,
    constructorArguements: ctorHex,
  });
  console.log("  submit:", JSON.stringify(submit).slice(0, 200));
  if (submit.status !== "1") {
    if (/already verified/i.test(JSON.stringify(submit))) { console.log("  already verified ✓"); return true; }
    return false;
  }
  const guid = submit.result;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await post({ chainid: CHAINID, module: "contract", action: "checkverifystatus", guid, apikey: KEY });
    const r = JSON.stringify(st.result);
    if (/pass|verified/i.test(r)) { console.log("  ✅ verified:", st.result); return true; }
    if (/fail/i.test(r)) { console.log("  ❌ failed:", st.result); return false; }
    console.log("  …", st.result);
  }
  console.log("  timed out polling");
  return false;
}

async function main() {
  if (!KEY) throw new Error("ETHERSCAN_API_KEY not set");
  const results = {};
  for (const job of JOBS) {
    results[job[0]] = await verifyOne(job);
    await new Promise((r) => setTimeout(r, 1500)); // respect 3 calls/sec
  }
  console.log("\n=== summary ===");
  for (const [a, ok] of Object.entries(results)) console.log(`${ok ? "✅" : "❌"} ${a}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
