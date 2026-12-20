import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { LiveMarkets, matchBytes } from "../server/live-markets";
import { liveBetIx, liveClaimIx, liveMarketPda, livePositionPda } from "../src/chain/live-market";
import { ixDisc, PROGRAM_ID } from "../src/chain/program";

async function main() {
  const id = "12345678-1234-4234-a234-123456789abc";
  const signer = Keypair.generate();
  const bettor = Keypair.generate().publicKey;
  const writer = Object.create(LiveMarkets.prototype) as LiveMarkets;
  Object.assign(writer, { signer, program: PROGRAM_ID });
  assert.equal(writer.address(id).toBase58(), liveMarketPda(id, signer.publicKey).toBase58());
  assert.equal(matchBytes(id).toString("hex"), "1234567812344234a234123456789abc");
  assert.throws(() => matchBytes("not-a-match"));
  const bet = await liveBetIx(id, signer.publicKey, bettor, true, 123n);
  assert.deepEqual(bet.data.subarray(0, 8), Buffer.from(await ixDisc("place_live_bet")));
  assert.deepEqual(bet.data.subarray(8, 24), matchBytes(id));
  assert.equal(bet.data[24], 1);
  assert.equal(bet.data.readBigUInt64LE(25), 123n);
  assert(bet.keys[2].pubkey.equals(livePositionPda(writer.address(id), bettor)));
  assert(bet.keys[3].isSigner);
  const claim = await liveClaimIx(id, signer.publicKey, bettor);
  assert.equal(claim.keys.length, 4);
  assert(claim.keys[0].pubkey.equals(writer.address(id)));
  assert(!liveMarketPda(id, Keypair.generate().publicKey).equals(writer.address(id)));
  assert(new PublicKey(claim.keys[1].pubkey).equals(signer.publicKey));
  console.log("Live market PDA and instruction checks passed");
}
void main();
