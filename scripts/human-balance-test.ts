import {readFileSync} from "node:fs";
import {Sim} from "../src/engine/sim";
import {StrategicAgents} from "../src/engine/strategy";
const map=JSON.parse(readFileSync(new URL("../public/data/map.json",import.meta.url),"utf8"));
for(const mode of ["idle-crew","assisted-crew","idle-imposter","assisted-imposter"] as const){
 const result={CREW:0,IMPOSTER:0,tasks:0,meetings:0,kills:0,ticks:0};
 for(let seed=1;seed<=20;seed++){
  const s=new Sim(map,{seed,preGameTicks:0,human:"Red",imposter:mode.endsWith("imposter")?"Red":"Blue"});
  const bot=mode.startsWith("assisted")?new StrategicAgents(s):null;
  while(s.phase!=="over"){
   if(bot&&s.phase==="playing"&&s.ent("Red").alive){
    const a=(mode === "assisted-imposter" ? bot.decideImposter("Red") : bot.decide("Red")) ?? s.agents.get("Red")!.getAction(s.observation("Red"));
    const d=a.type==="MOVE"?a.data:"";
    Object.assign(s.input,{left:d==="LEFT",right:d==="RIGHT",up:d==="UP",down:d==="DOWN",kill:a.type==="KILL" && !s.input.kill});
   }
   if (bot && s.phase === "meeting" && s.meetingPhase === 2 && !s.votes.has("Red")) {
    const vote = s.agents.get("Red")!.getAction(s.observation("Red"));
    if (vote.type === "VOTE") s.humanVote(vote.data,"Red");
   }
   s.step();
  }
  result[s.winner!]++;result.tasks+=s.tasksDone;result.kills+=s.fullLog.filter(e=>e.kind==="kill").length;result.ticks+=s.tick;result.meetings+=s.fullLog.filter(e=>e.kind==="meeting").length;
 }
 console.log(JSON.stringify({mode,...result}));
}
