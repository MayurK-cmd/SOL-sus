// Dry-run by default. Run once per legacy colour with the actual program upgrade
// authority; the new owner must be chosen explicitly and cannot be inferred.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { migrationIx, UPGRADEABLE_LOADER } from "./migration-ix";

const args = process.argv.slice(2);
function option(name: string) {
  const i = args.indexOf(name);
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Missing ${name}`);
  return args[i + 1];
}
async function main() {
  const colour = option("--colour");
  const bytes = Buffer.from(colour, "utf8");
  if (!bytes.length || bytes.length > 32) throw new Error("Colour must contain 1–32 UTF-8 bytes");
  const owner = new PublicKey(option("--owner"));
  if (owner.equals(PublicKey.default)) throw new Error("Owner cannot be the default public key");
  const programId = new PublicKey(option("--program"));
  const signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(option("--keypair"), "utf8"))));
  const rpc = option("--rpc");
  const conn = new Connection(rpc, "confirmed");
  const loader = UPGRADEABLE_LOADER;
  const [programData] = PublicKey.findProgramAddressSync([programId.toBuffer()], loader);
  const [agent] = PublicKey.findProgramAddressSync([Buffer.from("agent"), bytes], programId);
  const [programInfo, dataInfo, agentInfo] = await Promise.all([conn.getAccountInfo(programId), conn.getAccountInfo(programData), conn.getAccountInfo(agent)]);
  if (!programInfo?.owner.equals(loader) || !programInfo.executable || !dataInfo?.owner.equals(loader) || dataInfo.data.length < 45 || dataInfo.data.readUInt32LE(0) !== 3 || dataInfo.data[12] !== 1 || !dataInfo.data.subarray(13, 45).equals(signer.publicKey.toBuffer())) throw new Error("Keypair is not the current program upgrade authority");
  const disc = createHash("sha256").update("account:AgentStats").digest().subarray(0, 8);
  if (!agentInfo?.owner.equals(programId) || agentInfo.data.length !== 61 || !agentInfo.data.subarray(0, 8).equals(disc)) throw new Error("Account is not an unmigrated legacy AgentStats");
  const length = agentInfo.data.readUInt32LE(8);
  if (length !== bytes.length || !agentInfo.data.subarray(12, 12 + length).equals(bytes)) throw new Error("Legacy account colour mismatch");
  const instruction = migrationIx(programId, colour, owner, signer.publicKey);
  console.log(JSON.stringify({ cluster: rpc, program: programId.toBase58(), agent: agent.toBase58(), colour, newOwner: owner.toBase58(), gamesPlayed: agentInfo.data.readBigUInt64LE(12 + length).toString(), wins: agentInfo.data.readBigUInt64LE(20 + length).toString(), execute: args.includes("--execute") }, null, 2));
  if (!args.includes("--execute")) { console.log("Dry run only; pass --execute to submit after reviewing."); return; }
  const recent = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ ...recent, feePayer: signer.publicKey }).add(instruction);
  tx.sign(signer);
  const signature = await conn.sendRawTransaction(tx.serialize());
  const confirmation = await conn.confirmTransaction({ signature, ...recent }, "confirmed");
  if (confirmation.value.err) throw new Error(`Migration failed: ${JSON.stringify(confirmation.value.err)}`);
  console.log(`Confirmed: ${signature}`);
}
main().catch(e => { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; });
