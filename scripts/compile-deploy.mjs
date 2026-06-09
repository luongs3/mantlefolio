// Recompile FolioVault with optimizer runs=1 (minimize deploy gas) → build-min/
import solc from "solc"; import fs from "node:fs"; import path from "node:path"; import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const outDir=path.join(root,"build-min"); fs.mkdirSync(outDir,{recursive:true});
const sources={}; for(const f of fs.readdirSync(path.join(root,"contracts")).filter(f=>f.endsWith(".sol"))) sources[f]={content:fs.readFileSync(path.join(root,"contracts",f),"utf8")};
const input={language:"Solidity",sources,settings:{optimizer:{enabled:true,runs:1},evmVersion:"paris",outputSelection:{"*":{"*":["abi","evm.bytecode.object"]}}}};
fs.writeFileSync(path.join(outDir,"standard-input.json"),JSON.stringify(input,null,2));
const out=JSON.parse(solc.compile(JSON.stringify(input)));
const errs=(out.errors||[]).filter(e=>e.severity==="error"); if(errs.length){errs.forEach(e=>console.error(e.formattedMessage));process.exit(1);}
for(const file of Object.keys(out.contracts)) for(const name of Object.keys(out.contracts[file])){const c=out.contracts[file][name];fs.writeFileSync(path.join(outDir,`${name}.json`),JSON.stringify({abi:c.abi,bytecode:"0x"+c.evm.bytecode.object},null,2));}
console.log("FolioVault runs=1 bytecode bytes:",(out.contracts["FolioVault.sol"].FolioVault.evm.bytecode.object.length)/2);
