//! Prints the program's own instruction encoding and account layouts as JSON so the TypeScript
//! client can be checked against them (scripts/chain-encoding-test.ts). The client hand-encodes
//! Borsh instead of using an IDL, so this test is what keeps the two in sync.
//!
//!     cargo test --test encoding -- --nocapture      (writes target/chain-expected.json)
use anchor_lang::{AccountSerialize, InstructionData, ToAccountMetas};
use solsus_solana::{instruction as ix, ID};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn metas<A: ToAccountMetas>(a: &A) -> Vec<String> {
    a.to_account_metas(None)
        .iter()
        .map(|m| format!("{}:{}", m.is_signer as u8, m.is_writable as u8))
        .collect()
}

const HASH: [u8; 32] = [7u8; 32];
const GAME: u64 = 1_700_000_000;

#[test]
fn dump_encoding() {
    let k = anchor_lang::prelude::Pubkey::new_from_array([1u8; 32]);
    // A GameState serialised by the program's own Anchor code, for the client's decoder.
    let game_state_sample = {
        let gs = solsus_solana::GameState {
            game_id: GAME, game_hash: HASH, status: solsus_solana::GameStatus::Locked, resolver: k,
            agent_colours: vec!["Red".into(), "Blue".into(), "Lime".into()],
            imposter_colour: "Blue".into(), winner: "CREW".into(), tick_count: 42, bump: 254,
            imposter_index: 1, vrf_randomness: [5u8; 32], er_validator: k, created_at: 1_700_000_123,
        };
        let mut buf = Vec::new();
        gs.try_serialize(&mut buf).unwrap();
        hex(&buf)
    };
    let ticket_sample = {
        let mut positions = [solsus_solana::Position::default(); solsus_solana::MAX_POSITIONS];
        positions[0] = solsus_solana::Position { market_index: 3, yes: 5_000, no: 0 };
        positions[1] = solsus_solana::Position { market_index: 130, yes: 0, no: 7_000 };
        let t = solsus_solana::Ticket { game_id: GAME, owner: k, balance: 88_000, deposited: 100_000, count: 2, positions, bump: 253 };
        let mut buf = Vec::new();
        t.try_serialize(&mut buf).unwrap();
        hex(&buf)
    };
    let pda = |seeds: &[&[u8]], prog: &anchor_lang::prelude::Pubkey| anchor_lang::prelude::Pubkey::find_program_address(seeds, prog).0.to_string();
    let ticket_pda = anchor_lang::prelude::Pubkey::find_program_address(&[b"ticket", &GAME.to_le_bytes(), k.as_ref()], &ID).0;
    let sk = session_keys::ID;
    let out = serde_json::json!({
        "programId": ID.to_string(),
        "data": {
            "register_agent": hex(&ix::RegisterAgent { colour: "Red".into() }.data()),
            "update_agent": hex(&ix::UpdateAgent { _colour: "Red".into(), won: true }.data()),
            "create_game": hex(&ix::CreateGame { game_id: GAME, game_hash: HASH, agent_colours: vec!["Red".into(), "Blue".into()], er_validator: k }.data()),
            "create_market": hex(&ix::CreateMarket { game_id: GAME, market_index: 3, question: "Will the Crew win?".into() }.data()),
            "delegate_game": hex(&ix::DelegateGame { game_id: GAME }.data()),
            "delegate_market": hex(&ix::DelegateMarket { game_id: GAME, market_index: 3 }.data()),
            "lock_game": hex(&ix::LockGame { _game_id: GAME, caller_seed: HASH }.data()),
            "callback_pick_imposter": hex(&ix::CallbackPickImposter { randomness: HASH }.data()),
            "record_game_tick": hex(&ix::RecordGameTick { game_id: GAME, event_type: "KILL".into(), agent_colour: "Red".into(), data_json: "{}".into() }.data()),
            "place_bet": hex(&ix::PlaceBet { _game_id: GAME, market_index: 3, yes: true, amount_lamports: 100_000_000 }.data()),
            "open_ticket": hex(&ix::OpenTicket { game_id: GAME, amount_lamports: 250_000_000 }.data()),
            "delegate_ticket": hex(&ix::DelegateTicket { game_id: GAME }.data()),
            "settle_accounts": hex(&ix::SettleAccounts { game_id: GAME }.data()),
            "claim_ticket": hex(&ix::ClaimTicket { game_id: GAME }.data()),
            "cancel_game": hex(&ix::CancelGame { game_id: GAME }.data()),
            "create_session_v2": hex(&session_keys::instruction::CreateSessionV2 { top_up: Some(true), valid_until: Some(1_700_003_600), lamports: Some(10_000_000) }.data()),
            "revoke_session_v2": hex(&session_keys::instruction::RevokeSessionV2 {}.data()),
            "finish_game": hex(&ix::FinishGame { game_id: GAME, imposter_colour: "Red".into(), winner: "CREW".into(), outcomes: vec![true, false, true], replay_hash: HASH }.data()),
            "commit_and_undelegate_game": hex(&ix::CommitAndUndelegateGame {}.data()),
            "resolve_market_base": hex(&ix::ResolveMarketBase { _game_id: GAME, _market_index: 3, outcome: true }.data()),
            "initialize_config": hex(&ix::InitializeConfig { admin: k }.data()),
            "set_admin": hex(&ix::SetAdmin { new_admin: k }.data()),
            "create_agent_token": hex(&ix::CreateAgentToken { colour: "Red".into(), personality: "balanced".into(), price_lamports_per_token: 1_000 }.data()),
            "create_prize_pool": hex(&ix::CreatePrizePool { game_id: GAME, platform_wallet: k }.data()),
            "create_token_reward": hex(&ix::CreateTokenReward { _game_id: GAME, _colour: "Red".into(), percentage: 100 }.data()),
        },
        "accounts": {
            "register_agent": metas(&solsus_solana::__client_accounts_register_agent::RegisterAgent { agent_stats: k, authority: k, system_program: k, config: k }),
            "update_agent": metas(&solsus_solana::__client_accounts_update_agent::UpdateAgent { agent_stats: k, authority: k }),
            "create_game": metas(&solsus_solana::__client_accounts_create_game::CreateGame { game_state: k, authority: k, system_program: k, config: k }),
            "create_market": metas(&solsus_solana::__client_accounts_create_market::CreateMarket { market_state: k, authority: k, system_program: k, config: k }),
            "delegate_game": metas(&solsus_solana::__client_accounts_delegate_game::DelegateGame {
                buffer_game_state: k, delegation_record_game_state: k, delegation_metadata_game_state: k,
                game_state: k, payer: k, owner_program: k, delegation_program: k, system_program: k,
            }),
            "delegate_market": metas(&solsus_solana::__client_accounts_delegate_market::DelegateMarket {
                buffer_market_state: k, delegation_record_market_state: k, delegation_metadata_market_state: k,
                market_state: k, payer: k, game_state: k, owner_program: k, delegation_program: k, system_program: k,
            }),
            "open_ticket": metas(&solsus_solana::__client_accounts_open_ticket::OpenTicket { ticket: k, owner: k, game_state: k, system_program: k }),
            "delegate_ticket": metas(&solsus_solana::__client_accounts_delegate_ticket::DelegateTicket {
                buffer_ticket: k, delegation_record_ticket: k, delegation_metadata_ticket: k,
                ticket: k, payer: k, game_state: k, owner_program: k, delegation_program: k, system_program: k,
            }),
            "settle_accounts": metas(&solsus_solana::__client_accounts_settle_accounts::SettleAccounts { payer: k, game_state: k, magic_program: k, magic_context: k }),
            "claim_ticket": metas(&solsus_solana::__client_accounts_claim_ticket::ClaimTicket { game_state: k, ticket: k, owner: k }),
            "cancel_game": metas(&solsus_solana::__client_accounts_cancel_game::CancelGame { game_state: k, caller: k }),
            "create_session_v2": metas(&session_keys::accounts::CreateSessionTokenV2 { session_token: k, session_signer: k, fee_payer: k, authority: k, target_program: k, system_program: k }),
            "revoke_session_v2": metas(&session_keys::accounts::RevokeSessionTokenV2 { session_token: k, fee_payer: k, authority: k, system_program: k }),
            "lock_game": metas(&solsus_solana::__client_accounts_lock_game::LockGame {
                payer: k, game_state: k, oracle_queue: k, program_identity: k, vrf_program: k, slot_hashes: k, system_program: k,
            }),
            "callback_pick_imposter": metas(&solsus_solana::__client_accounts_callback_pick_imposter::CallbackPickImposter { vrf_program_identity: k, game_state: k }),
            "record_game_tick": metas(&solsus_solana::__client_accounts_record_game_tick::RecordGameTick { game_state: k, authority: k }),
            "place_bet": metas(&solsus_solana::__client_accounts_place_bet::PlaceBet { market_state: k, ticket: k, signer: k, game_state: k, session_token: Some(k) }),
            "place_bet_no_session": metas(&solsus_solana::__client_accounts_place_bet::PlaceBet { market_state: k, ticket: k, signer: k, game_state: k, session_token: None }),
            "finish_game": metas(&solsus_solana::__client_accounts_finish_game::FinishGame { game_state: k, authority: k }),
            "commit_and_undelegate_game": metas(&solsus_solana::__client_accounts_commit_game::CommitGame { payer: k, game_state: k, magic_program: k, magic_context: k }),
            "resolve_market_base": metas(&solsus_solana::__client_accounts_resolve_market_base::ResolveMarketBase { game_state: k, market_state: k, authority: k }),
            "initialize_config": metas(&solsus_solana::__client_accounts_initialize_config::InitializeConfig { config: k, authority: k, program: k, program_data: k, system_program: k }),
            "set_admin": metas(&solsus_solana::__client_accounts_set_admin::SetAdmin { config: k, admin: k }),
            "create_agent_token": metas(&solsus_solana::__client_accounts_create_agent_token::CreateAgentToken {
                agent_token_state: k, mint: k, vault_token_account: k, authority: k,
                token_program: k, associated_token_program: k, system_program: k, config: k,
            }),
            "create_prize_pool": metas(&solsus_solana::__client_accounts_create_prize_pool::CreatePrizePool { prize_pool: k, authority: k, system_program: k, config: k }),
            "create_token_reward": metas(&solsus_solana::__client_accounts_create_token_reward::CreateTokenReward {
                prize_pool: k, agent_token_state: k, token_reward: k, authority: k, system_program: k,
            }),
        },
        "pda": {
            "game": anchor_lang::prelude::Pubkey::find_program_address(&[b"game", &GAME.to_le_bytes()], &ID).0.to_string(),
            "market3": anchor_lang::prelude::Pubkey::find_program_address(&[b"market", &GAME.to_le_bytes(), &[3u8]], &ID).0.to_string(),
            "agentRed": anchor_lang::prelude::Pubkey::find_program_address(&[b"agent", b"Red"], &ID).0.to_string(),
            "config": anchor_lang::prelude::Pubkey::find_program_address(&[b"config"], &ID).0.to_string(),
            "programData": anchor_lang::prelude::Pubkey::find_program_address(&[ID.as_ref()], &anchor_lang::solana_program::bpf_loader_upgradeable::ID).0.to_string(),
            "userMarketStart": solsus_solana::USER_MARKET_START,
            "noImposter": solsus_solana::NO_IMPOSTER,
            "vrfIdentity": anchor_lang::prelude::Pubkey::find_program_address(&[b"identity"], &ID).0.to_string(),
            "vrfCallbackIdentity": anchor_lang::prelude::Pubkey::new_from_array(ephemeral_rollups_sdk::vrf::consts::scoped_vrf_identity_const(&ID).0).to_string(),
            "ticket": ticket_pda.to_string(),
            "sessionProgram": sk.to_string(),
            "sessionTokenV2": pda(&[b"session_token_v2", ID.as_ref(), k.as_ref(), k.as_ref()], &sk),
            "maxPositions": solsus_solana::MAX_POSITIONS,
            "cancelAfterSecs": solsus_solana::CANCEL_AFTER_SECS,
            "delegationProgram": ephemeral_rollups_sdk::id().to_string(),
            "delegateBufferTicket": ephemeral_rollups_sdk::pda::delegate_buffer_pda_from_delegated_account_and_owner_program(&ticket_pda, &ID).to_string(),
            "delegationRecordTicket": ephemeral_rollups_sdk::pda::delegation_record_pda_from_delegated_account(&ticket_pda).to_string(),
            "delegationMetadataTicket": ephemeral_rollups_sdk::pda::delegation_metadata_pda_from_delegated_account(&ticket_pda).to_string(),
            "magicProgram": ephemeral_rollups_sdk::consts::MAGIC_PROGRAM_ID.to_string(),
            "magicContext": ephemeral_rollups_sdk::consts::MAGIC_CONTEXT_ID.to_string(),
            "vrfProgram": ephemeral_rollups_sdk::vrf::consts::VRF_PROGRAM_ID.to_string(),
            "vrfDefaultQueue": ephemeral_rollups_sdk::vrf::consts::DEFAULT_QUEUE.to_string(),
            "vrfEphemeralQueue": ephemeral_rollups_sdk::vrf::consts::DEFAULT_EPHEMERAL_QUEUE.to_string(),
        },
        "gameStateSample": game_state_sample,
        "ticketSample": ticket_sample,
    });
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/chain-expected.json");
    std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap()).unwrap();
    println!("wrote {}", path.display());
}
