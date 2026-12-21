import assert from "node:assert/strict";
import { POST } from "../src/app/api/agent/route";
import { COLOURS } from "../src/engine/constants";

function rewrite(speakers: readonly string[]) {
  const intents = speakers.map(speaker => ({
    speaker, act: "accuse", target: "Blue", line: "I suspect Blue.", voice: ["Short."], role: "IMPOSTER",
  }));
  return POST(new Request("http://localhost/api/agent", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "rewrite", intents }),
  }));
}

async function main() {
 const saved={...process.env}, original=globalThis.fetch;
 try {
  process.env.LLM_MODE="lite"; process.env.LLM_API_KEY="test-only"; process.env.ANTHROPIC_API_KEY="test-only"; process.env.LLM_MODEL="test";
  for (const provider of ["openai","anthropic","ollama"]) {
   process.env.LLM_PROVIDER=provider;
   let calls = 0;
   globalThis.fetch = async (_url, init) => {
     calls++;
     const b = JSON.parse(String(init?.body));
     assert.equal(provider === "ollama" ? b.options.num_predict : b.max_tokens, 60);
     assert(!(b.prompt ?? b.messages[0].content).includes("IMPOSTER"));
     const output = JSON.stringify({
       Red: "I suspect Blue.", White: "Agreed.", Green: "x".repeat(241), Orange: false,
       constructor: "extra", ["__proto__"]: "extra", unknown: "extra",
     });
     return Response.json(provider === "openai" ? { choices: [{ message: { content: output } }] }
       : provider === "anthropic" ? { content: [{ text: output }] } : { response: output });
   };
   for (const speaker of ["__proto__", "constructor", "prototype", "toString", "unknown", "red", ""]) {
     assert.equal((await rewrite(["Red", speaker])).status, 400);
   }
   assert.equal(calls, 0, "invalid speakers must be rejected before contacting a provider");
   const response = await rewrite(COLOURS);
   assert.equal(response.status, 200);
   assert.deepEqual(await response.json(), { lines: { Red: "I suspect Blue.", White: "Agreed." } });
   const single = await rewrite(["Red"]);
   assert.deepEqual(await single.json(), { lines: { Red: "I suspect Blue." } }, "omit unrequested speakers");
  }
  console.log("provider token limits, public payload and speaker restrictions verified");
 } finally { globalThis.fetch=original; for(const k of ["LLM_MODE","LLM_API_KEY","ANTHROPIC_API_KEY","LLM_MODEL","LLM_PROVIDER"]) {if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k];} }
}
void main();
