import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { PROGRAM_ID, ixDisc, u64le } from "./program";

export function liveMatchBytes(id: string): Buffer {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error("Invalid match UUID");
  return Buffer.from(id.replaceAll("-", ""), "hex");
}
export function liveMarketPda(id: string, authority: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("live_market"), authority.toBuffer(), liveMatchBytes(id)], PROGRAM_ID)[0];
}
export function livePositionPda(market: PublicKey, bettor: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("live_position"), market.toBuffer(), bettor.toBuffer()], PROGRAM_ID)[0];
}
const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
export async function liveBetIx(id: string, authority: PublicKey, bettor: PublicKey, yes: boolean, lamports: bigint) {
  const market = liveMarketPda(id, authority);
  return new TransactionInstruction({ programId: PROGRAM_ID, keys: [meta(market, false, true), meta(authority, false, false), meta(livePositionPda(market, bettor), false, true), meta(bettor, true, true), meta(SystemProgram.programId, false, false)], data: Buffer.concat([Buffer.from(await ixDisc("place_live_bet")), liveMatchBytes(id), Buffer.from([Number(yes)]), Buffer.from(u64le(lamports))]) });
}
export async function liveClaimIx(id: string, authority: PublicKey, bettor: PublicKey) {
  const market = liveMarketPda(id, authority);
  return new TransactionInstruction({ programId: PROGRAM_ID, keys: [meta(market, false, true), meta(authority, false, false), meta(livePositionPda(market, bettor), false, true), meta(bettor, true, true)], data: Buffer.concat([Buffer.from(await ixDisc("claim_live_bet")), liveMatchBytes(id)]) });
}
