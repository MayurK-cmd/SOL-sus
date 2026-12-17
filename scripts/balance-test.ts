import {readFileSync} from "node:fs";
import {Sim} from "../src/engine/sim";
const map=JSON.parse(readFileSync(new URL("../public/data/map.json",import.meta.url),"utf8"));
const outcomes={CREW:0,IMPOSTER:0, meetings:0, tasks:0, kills:0};
for(let seed=1;seed<=20;seed++){const s=new Sim(map,{seed,preGameTicks:0});while(s.phase!=="over")s.step();outcomes[s.winner!]++;outcomes.meetings+=s.fullLog.filter(e=>e.kind==="meeting").length;outcomes.kills+=s.fullLog.filter(e=>e.kind==="kill").length;outcomes.tasks+=s.tasksDone;}
console.log(JSON.stringify(outcomes));
