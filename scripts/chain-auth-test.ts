import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as start } from "../src/app/api/chain/start/route";
import { POST as tick } from "../src/app/api/chain/tick/route";
import { POST as end } from "../src/app/api/chain/end/route";

async function main() {
  process.env.CHAIN_WRITER = "1";
  for (const handler of [start, tick, end]) {
    const request = (key?: string) => new NextRequest("http://localhost/api/chain", {
      method: "POST", headers: { "content-type": "application/json", ...(key ? { "x-api-key": key } : {}) }, body: "{}",
    });
    delete process.env.CHAIN_API_KEY;
    assert.equal((await handler(request())).status, 503);
    process.env.CHAIN_API_KEY = "test-key";
    assert.equal((await handler(request())).status, 401);
    assert.equal((await handler(request("incorrect"))).status, 401);
  }
  console.log("Chain API authorization checks passed");
}
void main();
