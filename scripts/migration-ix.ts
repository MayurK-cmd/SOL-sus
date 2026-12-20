import { createHash } from "node:crypto";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export function migrationIx(programId: PublicKey, colour: string, owner: PublicKey, upgradeAuthority: PublicKey) {
  const bytes = Buffer.from(colour, "utf8");
  if (!bytes.length || bytes.length > 32 || owner.equals(PublicKey.default)) throw new Error("Invalid colour or owner");
  const [agent] = PublicKey.findProgramAddressSync([Buffer.from("agent"), bytes], programId);
  const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], UPGRADEABLE_LOADER);
  const len = Buffer.alloc(4); len.writeUInt32LE(bytes.length);
  return new TransactionInstruction({ programId, keys: [
    { pubkey: agent, isSigner: false, isWritable: true },
    { pubkey: programId, isSigner: false, isWritable: false },
    { pubkey: programData, isSigner: false, isWritable: false },
    { pubkey: upgradeAuthority, isSigner: true, isWritable: true },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ], data: Buffer.concat([createHash("sha256").update("global:migrate_agent_stats").digest().subarray(0, 8), len, bytes, owner.toBuffer()]) });
}
