// One-time setup after deploying the program: create the Config PDA that names the admin key.
// The admin is the only key allowed to register agents, create games, agent tokens, prize pools
// and server markets (indices below USER_MARKET_START). Point it at the server writer's keypair
// (SOLANA_KEYPAIR_PATH in the web app) so the server-run match (src/server/match.ts) can record matches.
//
//   npx tsx scripts/init-config.ts [ADMIN_PUBKEY]
//
// Must be signed by the program's upgrade authority (the deploy wallet), read from
// UPGRADE_AUTHORITY_KEYPAIR or ~/.config/solana/id.json. ADMIN_PUBKEY defaults to the public key
// of SOLANA_KEYPAIR_PATH, else the upgrade authority itself. If the config already exists, the
// script prints the current admin and, when the signer is that admin and a different ADMIN_PUBKEY
// is given, hands the role over with set_admin.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_ID, RPC_URL, configPda, ixInitializeConfig, ixSetAdmin } from "../src/chain/ix";

const loadKeypair = (path: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));

async function send(conn: Connection, signer: Keypair, ix: TransactionInstruction) {
  const tx = new Transaction().add(ix);
  tx.feePayer = signer.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(signer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  return sig;
}

async function main() {
  const rpc = process.env.SOLANA_RPC_URL ?? RPC_URL;
  const conn = new Connection(rpc, "confirmed");
  const signer = loadKeypair(process.env.UPGRADE_AUTHORITY_KEYPAIR ?? join(homedir(), ".config", "solana", "id.json"));
  const admin = process.argv[2]
    ? new PublicKey(process.argv[2])
    : process.env.SOLANA_KEYPAIR_PATH
      ? loadKeypair(process.env.SOLANA_KEYPAIR_PATH).publicKey
      : signer.publicKey;

  console.log(`program: ${PROGRAM_ID.toBase58()}\nrpc:     ${rpc}\nsigner:  ${signer.publicKey.toBase58()}\nconfig:  ${configPda().toBase58()}`);

  const existing = await conn.getAccountInfo(configPda());
  if (existing) {
    const current = new PublicKey(existing.data.subarray(8, 40));
    console.log(`config exists, admin = ${current.toBase58()}`);
    if (current.equals(admin)) return console.log("nothing to do");
    if (!current.equals(signer.publicKey)) {
      console.error("signer is not the current admin; cannot change it");
      process.exit(1);
    }
    console.log(`set_admin -> ${admin.toBase58()}: ${await send(conn, signer, ixSetAdmin(signer.publicKey, admin))}`);
    return;
  }
  console.log(`initialize_config admin=${admin.toBase58()}: ${await send(conn, signer, ixInitializeConfig(signer.publicKey, admin))}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
