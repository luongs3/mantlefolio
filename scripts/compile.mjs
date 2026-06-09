// Compile FolioVault + MockRWA with solc-js (hardhat's native EDR binary SIGBUSes
// in some sandboxes). Emits build/<Name>.json with { abi, bytecode } and
// build/standard-input.json for Blockscout source verification.
import solc from "solc";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const contractsDir = path.join(root, "contracts");
const outDir = path.join(root, "build");
fs.mkdirSync(outDir, { recursive: true });

const sources = {};
for (const f of fs.readdirSync(contractsDir).filter((f) => f.endsWith(".sol"))) {
  sources[f] = { content: fs.readFileSync(path.join(contractsDir, f), "utf8") };
}

const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris",
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

fs.writeFileSync(path.join(outDir, "standard-input.json"), JSON.stringify(input, null, 2));

const out = JSON.parse(solc.compile(JSON.stringify(input)));

const errors = (out.errors || []).filter((e) => e.severity === "error");
if (errors.length) {
  for (const e of errors) console.error(e.formattedMessage);
  process.exit(1);
}
for (const w of out.errors || []) console.warn(w.formattedMessage);

let n = 0;
for (const file of Object.keys(out.contracts || {})) {
  for (const name of Object.keys(out.contracts[file])) {
    const c = out.contracts[file][name];
    fs.writeFileSync(
      path.join(outDir, `${name}.json`),
      JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }, null, 2),
    );
    console.log(`compiled ${name} (${file})`);
    n++;
  }
}
console.log(`done: ${n} contract(s) → build/`);
