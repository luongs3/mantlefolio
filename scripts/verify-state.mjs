import {ethers} from "ethers"; import fs from "node:fs";
const provider=new ethers.JsonRpcProvider("https://rpc.sepolia.mantle.xyz",{chainId:5003,name:"m"});
const dep=JSON.parse(fs.readFileSync(new URL("../deployment.json",import.meta.url),"utf8"));
const V=dep.contracts.FolioVault;
const abi=["function decisionCount() view returns (uint256)","function currentAllocationBps() view returns (uint16[3])","function totalUnits_() view returns (uint256)","function agent() view returns (address)","function owner() view returns (address)","function riskProfile() view returns (uint8)","function getDecision(uint256) view returns (uint64,uint16[3],uint8,uint16,bytes32,string)"];
const vault=new ethers.Contract(V,abi,provider);
const tokenAbi=["function owner() view returns(address)","function balanceOf(address) view returns(uint256)","function symbol() view returns(string)"];
console.log("FolioVault:",V);
console.log("owner:",await vault.owner());
console.log("agent:",await vault.agent());
console.log("riskProfile:",Number(await vault.riskProfile()));
console.log("totalUnits:",(await vault.totalUnits_()).toString());
console.log("allocationBps:",(await vault.currentAllocationBps()).map(Number));
console.log("decisionCount:",(await vault.decisionCount()).toString());
const dc=Number(await vault.decisionCount());
if(dc>0){const d=await vault.getDecision(0);console.log("decision[0]:",{ts:Number(d[0]),alloc:d[1].map(Number),profile:Number(d[2]),conf:Number(d[3]),uri:d[5]});}
console.log("--- tokens (owner should be vault, balance from seed) ---");
for(const [n,a] of Object.entries(dep.contracts)){ if(n==="FolioVault")continue; const t=new ethers.Contract(a,tokenAbi,provider);
  console.log(`${n} ${a} owner=${await t.owner()} vaultBal=${(await t.balanceOf(V)).toString()}`);}
