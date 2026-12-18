// Cross-checks the hand-written client encoding against the program itself.
//
//   cd contracts/solsus-solana && cargo test --test encoding -- --nocapture   # writes the fixture
//   npx tsx scripts/chain-encoding-test.ts
//
// The client does not use an Anchor IDL: it Borsh-encodes every instruction by hand. This test
// fails if a discriminator, a field order, a field type or an account list drifts away from
// contracts/solsus-solana/programs/solsus-solana/src/lib.rs.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import {
  DISC, agentPda, gamePda, claimIx, ixCommitAndUndelegate, ixCreateGame, ixCreateMarket,
  ixDelegateGame, ixDelegateMarket, ixFinishGame, ixRecordTick, placeBetIx, ixRegisterAgent,
  ixResolveMarket, ixLockGame, ixCallbackPickImposter, ixUpdateAgent, marketPda, decodeGameState, NO_IMPOSTER,
  vrfProgramIdentityPda, vrfCallbackIdentityPda, VRF_PROGRAM_ID, VRF_DEFAULT_QUEUE, VRF_EPHEMERAL_QUEUE, configPda, programDataPda, ixInitializeConfig, ixSetAdmin,
  USER_MARKET_START, ACCOUNT_DISC,
} from "../src/chain/ix";
import * as browser from "../src/chain/program";

const FIXTURE = "contracts/solsus-solana/target/chain-expected.json";
if (!existsSync(FIXTURE)) {
  console.error(`missing ${FIXTURE} — run: cd contracts/solsus-solana && cargo test --test encoding -- --nocapture`);
  process.exit(1);
}
const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  programId: string;
  data: Record<string, string>;
  accounts: Record<string, string[]>;
  pda: Record<string, string | number>;
  gameStateSample: string;
};

let failures = 0;
const check = (name: string, got: unknown, want: unknown) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    failures++;
    console.error(`FAIL ${name}\n  client: ${g}\n  program: ${w}`);
  }
};
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const flags = (ix: { keys: { isSigner: boolean; isWritable: boolean }[] }) =>
  ix.keys.map((k) => `${k.isSigner ? 1 : 0}:${k.isWritable ? 1 : 0}`);

// 1. discriminators really are sha256("global:<name>")[0..8]
for (const [name, hexDisc] of Object.entries(DISC)) {
  const want = createHash("sha256").update(`global:${name}`).digest().subarray(0, 8).toString("hex");
  check(`disc ${name}`, hexDisc, want);
}
for (const [name, hexDisc] of Object.entries(ACCOUNT_DISC)) {
  check(`account disc ${name}`, hexDisc, createHash("sha256").update(`account:${name}`).digest().subarray(0, 8).toString("hex"));
}

// 2. instruction data, byte for byte
const GAME = 1_700_000_000;
const HASH = "07".repeat(32);
const authority = new PublicKey(new Uint8Array(32).fill(9));
const bettor = new PublicKey(new Uint8Array(32).fill(9));
const ones = new PublicKey(new Uint8Array(32).fill(1)); // matches `k` in tests/encoding.rs

const built: Record<string, { data: Uint8Array; keys: { isSigner: boolean; isWritable: boolean }[] }> = {
  register_agent: ixRegisterAgent(authority, "Red"),
  update_agent: ixUpdateAgent(authority, "Red", true),
  create_game: ixCreateGame(authority, GAME, HASH, ["Red", "Blue"]),
  create_market: ixCreateMarket(authority, GAME, 3, "Will the Crew win?"),
  delegate_game: ixDelegateGame(authority, GAME),
  delegate_market: ixDelegateMarket(authority, GAME, 3),
  lock_game: ixLockGame(authority, GAME, Buffer.from(HASH, "hex"), VRF_EPHEMERAL_QUEUE),
  callback_pick_imposter: ixCallbackPickImposter(GAME, Buffer.from(HASH, "hex")),
  record_game_tick: ixRecordTick(authority, GAME, "KILL", "Red", "{}"),
  place_bet: placeBetIx(GAME, 3, true, 100_000_000n, bettor),
  finish_game: ixFinishGame(authority, GAME, "Red", "CREW", [true, false, true], HASH),
  commit_and_undelegate_game: ixCommitAndUndelegate(authority, GAME, []),
  resolve_market_base: ixResolveMarket(authority, GAME, 3, true),
  claim_reward: claimIx(GAME, 3, bettor),
  initialize_config: ixInitializeConfig(authority, ones),
  set_admin: ixSetAdmin(authority, ones),
};

for (const [name, ix] of Object.entries(built)) {
  check(`data ${name}`, hex(ix.data), expected.data[name]);
  const want = expected.accounts[name];
  const got = flags(ix);
  // commit_and_undelegate_game appends the delegated markets as remaining accounts
  check(`accounts ${name}`, name === "commit_and_undelegate_game" ? got.slice(0, want.length) : got, want);
}

// 3. PDAs
check("pda game", gamePda(GAME).toBase58(), expected.pda.game);
check("pda market", marketPda(GAME, 3).toBase58(), expected.pda.market3);
check("pda agent", agentPda("Red").toBase58(), expected.pda.agentRed);
check("pda config", configPda().toBase58(), expected.pda.config);
check("pda config (browser)", browser.configPda().toBase58(), expected.pda.config);
check("pda programData", programDataPda().toBase58(), expected.pda.programData);
check("USER_MARKET_START", USER_MARKET_START, expected.pda.userMarketStart);
check("NO_IMPOSTER", NO_IMPOSTER, expected.pda.noImposter);
check("pda vrf identity", vrfProgramIdentityPda().toBase58(), expected.pda.vrfIdentity);
check("pda vrf callback identity", vrfCallbackIdentityPda().toBase58(), expected.pda.vrfCallbackIdentity);
check("vrf program", VRF_PROGRAM_ID.toBase58(), expected.pda.vrfProgram);
check("vrf base queue", VRF_DEFAULT_QUEUE.toBase58(), expected.pda.vrfDefaultQueue);
check("vrf ephemeral queue", VRF_EPHEMERAL_QUEUE.toBase58(), expected.pda.vrfEphemeralQueue);
// GameState decoder against an account the program itself serialised
{
  const g = decodeGameState(Buffer.from(expected.gameStateSample, "hex"));
  check("GameState decode", {
    gameId: String(g.gameId), status: g.status, colours: g.agentColours, imposter: g.imposterColour, winner: g.winner,
    tick: String(g.tickCount), imposterIndex: g.imposterIndex, rnd: hex(g.vrfRandomness), hash: hex(g.gameHash),
  }, {
    gameId: String(GAME), status: "Locked", colours: ["Red", "Blue", "Lime"], imposter: "Blue", winner: "CREW",
    tick: "42", imposterIndex: 1, rnd: "05".repeat(32), hash: HASH,
  });
}
check("USER_MARKET_START (browser)", browser.USER_MARKET_START, expected.pda.userMarketStart);
void (async () => {
  // the browser create_market builder must pass the same accounts as the tested one
  const browserMarket = await browser.createMarketIx(BigInt(GAME), 3, "Will the Crew win?", authority);
  check("accounts create_market (browser)", flags(browserMarket), expected.accounts.create_market);
  check("data create_market (browser)", hex(browserMarket.data), expected.data.create_market);
  const browserBuilt: Record<string, { data: Uint8Array; keys: { isSigner: boolean; isWritable: boolean }[] }> = {
    place_bet: await browser.placeBetIx(BigInt(GAME), 3, true, 100_000_000n, bettor),
    create_agent_token: await browser.createAgentTokenIx("Red", "balanced", 1_000n, authority),
    create_prize_pool: await browser.createPrizePoolIx(BigInt(GAME), ones, authority),
    create_token_reward: await browser.createTokenRewardIx(BigInt(GAME), "Red", 100, authority),
  };
  for (const [name, bix] of Object.entries(browserBuilt)) {
    check(`data ${name} (browser)`, hex(bix.data), expected.data[name]);
    check(`accounts ${name} (browser)`, flags(bix), expected.accounts[name]);
  }
  check("program id", (built.create_game as { programId?: PublicKey }).programId?.toBase58() ?? expected.programId, expected.programId);

  if (failures) {
    console.error(`\n${failures} encoding mismatch(es)`);
    process.exit(1);
  }
  console.log(`chain encoding OK — ${Object.keys(built).length} instructions + ${Object.keys(browserBuilt).length + 1} browser builders match the program byte for byte`);
})();
