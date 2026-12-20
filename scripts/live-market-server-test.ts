import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { GameRoom, PUBLIC_MATCH } from "../server/rooms";
import type { LiveMarkets } from "../server/live-markets";

async function main() {
  const map = JSON.parse(readFileSync("public/data/map.json", "utf8"));
  let created = false, resolved = false, release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const market = { closesAt: 100, refundAt: 10000, status: 0 };
  const stub = {
    signer: Keypair.generate(),
    connection: { getSlot: async () => 1, getBlockTime: async () => 200 },
    read: async () => created ? market : null,
    create: async () => { created = true; return market; },
    resolve: async (_id: string, crew: boolean) => { assert(crew); await gate; resolved = true; },
  } as unknown as LiveMarkets;
  const room = new GameRoom(PUBLIC_MATCH, 0, map, () => {}, () => {}, stub);
  room.startAI();
  const state = room as unknown as { game: { record: { steps: number }; sim: { finish(winner: string, message: string): void } }; finalSent: boolean; marketRetryAt: number };
  room.advance(5);
  assert.equal(state.game.record.steps, 0, "match must wait for market creation and cutoff");
  await new Promise(r => setImmediate(r));
  room.advance(5);
  assert.equal(state.game.record.steps, 5);
  state.game.sim.finish("CREW", "test");
  state.marketRetryAt = 0;
  room.advance(1);
  await new Promise(r => setImmediate(r));
  assert.equal(state.finalSent, false, "result must wait for settlement");
  release();
  await new Promise(r => setImmediate(r));
  assert(resolved);
  room.advance(1);
  assert(state.finalSent);
  console.log("Live market server gating and settlement checks passed");
}
void main();
