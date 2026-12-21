import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionExpiredBlockheightExceededError, TransactionInstruction } from "@solana/web3.js";

const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
export function matchBytes(matchId: string): Buffer {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(matchId)) throw new Error("Invalid match UUID");
  return Buffer.from(matchId.replaceAll("-", ""), "hex");
}

/** All market transactions and escrow stay on the Solana base layer. */
export class LiveMarkets {
  readonly connection: Connection;
  readonly signer: Keypair;
  readonly program: PublicKey;
  constructor(rpc: string, keypairPath: string, programId: string) {
    this.connection = new Connection(rpc, "confirmed");
    this.signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8"))));
    this.program = new PublicKey(programId);
  }
  address(id: string) {
    return PublicKey.findProgramAddressSync([Buffer.from("live_market"), this.signer.publicKey.toBuffer(), matchBytes(id)], this.program)[0];
  }
  async read(id: string) {
    const account = await this.connection.getAccountInfo(this.address(id), "confirmed");
    if (!account) return null;
    if (!account.owner.equals(this.program) || account.data.length < 90) throw new Error("Invalid live market account");
    const disc = createHash("sha256").update("account:LiveMarket").digest().subarray(0, 8);
    if (!account.data.subarray(0, 8).equals(disc) || !account.data.subarray(8, 40).equals(this.signer.publicKey.toBuffer()) || !account.data.subarray(40, 56).equals(matchBytes(id))) throw new Error("Live market identity mismatch");
    return { closesAt: Number(account.data.readBigInt64LE(56)), refundAt: Number(account.data.readBigInt64LE(64)), status: account.data[88] };
  }
  private async send(ix: TransactionInstruction) {
    // Same policy as src/server/chain.ts: a priority fee so the transaction lands on a busy
    // devnet, and a resend only when the blockhash expired (the transaction never landed).
    const microLamports = Number(process.env.SOLANA_PRIORITY_MICRO_LAMPORTS ?? 20_000);
    for (let attempt = 1; ; attempt++) {
      const recent = await this.connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ ...recent, feePayer: this.signer.publicKey });
      if (microLamports > 0) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports }));
      tx.add(ix);
      tx.sign(this.signer);
      const signature = await this.connection.sendRawTransaction(tx.serialize());
      try {
        const confirmation = await this.connection.confirmTransaction({ signature, ...recent }, "confirmed");
        if (confirmation.value.err) throw new Error(`Transaction failed: ${JSON.stringify(confirmation.value.err)}`);
        return;
      } catch (e) {
        if (attempt < 3 && e instanceof TransactionExpiredBlockheightExceededError) continue;
        throw e;
      }
    }
  }
  async create(id: string, closesAt: number, refundAt: number) {
    const existing = await this.read(id);
    if (existing) return existing;
    const times = Buffer.alloc(16);
    times.writeBigInt64LE(BigInt(closesAt), 0);
    times.writeBigInt64LE(BigInt(refundAt), 8);
    await this.send(new TransactionInstruction({ programId: this.program, keys: [meta(this.address(id), false, true), meta(this.signer.publicKey, true, true), meta(SystemProgram.programId, false, false)], data: Buffer.concat([discriminator("create_live_market"), matchBytes(id), times]) }));
    const created = await this.read(id);
    if (!created) throw new Error("Created market is not readable");
    return created;
  }
  async resolve(id: string, crewWon: boolean) {
    const market = await this.read(id);
    if (!market) throw new Error("Market does not exist");
    if (market.status === (crewWon ? 1 : 2)) return;
    if (market.status !== 0) throw new Error("Market resolved with a different outcome");
    await this.send(new TransactionInstruction({ programId: this.program, keys: [meta(this.address(id), false, true), meta(this.signer.publicKey, true, false)], data: Buffer.concat([discriminator("resolve_live_market"), matchBytes(id), Buffer.from([Number(crewWon)])]) }));
  }
}
