import assert from "node:assert/strict";
import { POST } from "../src/app/api/agent/route";
async function main() {
 const saved={...process.env}, original=globalThis.fetch;
 try {
  process.env.LLM_MODE="lite"; process.env.LLM_API_KEY="test-only"; process.env.ANTHROPIC_API_KEY="test-only"; process.env.LLM_MODEL="test";
  for (const provider of ["openai","anthropic","ollama"]) {
   process.env.LLM_PROVIDER=provider;
   globalThis.fetch=async (_url,init)=>{const b=JSON.parse(String(init?.body));assert.equal(provider==="ollama"?b.options.num_predict:b.max_tokens,60); assert(!JSON.stringify(b).includes('"role":"IMPOSTER"')); const output=JSON.stringify({Red:"I suspect Blue."});return Response.json(provider==="openai"?{choices:[{message:{content:output}}]}:provider==="anthropic"?{content:[{text:output}]}:{response:output});};
   const intents=Array.from({length:10},(_,i)=>({speaker:i===0?"Red":`P${i}`,act:"accuse",target:"Blue",line:"I suspect Blue.",voice:["Short."],role:"IMPOSTER"}));
   const response=await POST(new Request("http://localhost/api/agent",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({kind:"rewrite",intents})}));
   assert.equal(response.status,200);assert.equal((await response.json()).lines.Red,"I suspect Blue.");
  }
  console.log("provider token limits and public payload verified");
 } finally { globalThis.fetch=original; for(const k of ["LLM_MODE","LLM_API_KEY","ANTHROPIC_API_KEY","LLM_MODEL","LLM_PROVIDER"]) {if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k];} }
}
void main();
