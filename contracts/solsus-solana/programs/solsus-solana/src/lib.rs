#![allow(warnings)]

use anchor_lang::prelude::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};
use session_keys::{SessionTokenV2, ValidityCheckerV2};
use ephemeral_rollups_sdk::cpi::{DelegateConfig, delegate_account, DelegateAccounts};
use ephemeral_rollups_sdk::anchor::{vrf, vrf_callback};
use ephemeral_rollups_sdk::vrf as vrf_sdk;
use ephemeral_rollups_sdk::vrf::instructions::{create_request_randomness_ix_const, RequestRandomnessParams};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;

// Valid placeholder — replace with the real ID after `anchor deploy` prints it.
declare_id!("697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB");

/// Market indices below this are reserved for the server (admin). Users may create their own
/// markets at this index or above. Game ids are unix timestamps, so without the reservation anyone
/// could pre-create a future game's server markets with misleading questions.
pub const USER_MARKET_START: u8 = 128;

/// GameState.imposter_index before MagicBlock VRF has picked the Imposter.
pub const NO_IMPOSTER: u8 = u8::MAX;

/// Read a typed account of this program from an untyped one without keeping a borrow (used for
/// `del` accounts, which must stay untyped so Anchor does not write them after delegation).
fn load_owned<T: AccountDeserialize>(acc: &UncheckedAccount) -> Result<T> {
    require_keys_eq!(*acc.owner, crate::ID, ErrorCode::AccountOwnedByWrongProgram);
    let data = acc.try_borrow_data()?;
    T::try_deserialize(&mut &data[..])
}

/// Bets one ticket can hold, one entry per market.
pub const MAX_POSITIONS: usize = 8;
/// After this long a game that never finished can be cancelled by anyone, which refunds every stake.
pub const CANCEL_AFTER_SECS: i64 = 6 * 60 * 60;

/// Read a GameState whatever owns it right now: this program, or the delegation program while the
/// game is on the rollup (the base-layer copy keeps its data). The caller checks the address.
fn read_game_any_owner(acc: &UncheckedAccount) -> Result<GameState> {
    let data = acc.try_borrow_data()?;
    GameState::try_deserialize(&mut &data[..])
}

/// Delegation settings for a game's accounts: its pinned validator (if any), and no periodic
/// commits (`DelegateConfig::default()` = u32::MAX ms). State is committed only when the program
/// asks (settle_accounts / commit_and_undelegate_game). A timed commit every few seconds would
/// pass MagicBlock's 10 free commits per delegated account within one match.
fn delegate_config(gs: &GameState) -> DelegateConfig {
    DelegateConfig {
        validator: (gs.er_validator != Pubkey::default()).then_some(gs.er_validator),
        ..DelegateConfig::default()
    }
}

/// A ticket is spent by its owner's wallet or by a MagicBlock session key the owner created for
/// this program (gpl_session `SessionTokenV2`, still valid). Session keys let the betting page sign
/// bets on the rollup without a wallet popup per bet.
fn check_ticket_signer<'info>(
    signer: &Signer<'info>,
    owner: Pubkey,
    session: &Option<Account<'info, SessionTokenV2>>,
) -> Result<()> {
    if signer.key() == owner {
        return Ok(());
    }
    let token = session.as_ref().ok_or(SolSusError::NotTicketOwner)?;
    require!(
        token.authority == owner && token.session_signer == signer.key() && token.target_program == crate::ID,
        SolSusError::InvalidSession
    );
    let valid = token.validate(ValidityCheckerV2 {
        session_token: token.clone(),
        session_signer: signer.clone(),
        authority: owner,
        target_program: crate::ID,
    })?;
    require!(valid, SolSusError::InvalidSession);
    Ok(())
}

/// Move lamports between two accounts this program owns (works on the rollup too, where both are
/// delegated; the balances settle to the base layer when they are committed together).
fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<()> {
    let mut f = from.try_borrow_mut_lamports()?;
    let mut t = to.try_borrow_mut_lamports()?;
    **f = f.checked_sub(amount).ok_or(SolSusError::InsufficientBalance)?;
    **t = t.checked_add(amount).ok_or(SolSusError::Overflow)?;
    Ok(())
}

/// This program's VRF requester identity PDA ([b"identity"]), derived at compile time.
const VRF_PROGRAM_IDENTITY: Pubkey = vrf_sdk::consts::program_identity_pubkey(&crate::ID);

// ─────────────────────────────────────────────────────────────
//  #[ephemeral] MUST precede #[program].
//  It injects process_undelegation so delegated accounts can
//  exit the ER back to base layer.
// ─────────────────────────────────────────────────────────────
#[ephemeral]
#[program]
pub mod solsus_solana {
    use super::*;

    // ── ADMIN CONFIG ──────────────────────────────────────────

    /// One-time setup: create the Config PDA naming the admin key (the server writer) allowed to
    /// create games, agents, agent tokens and prize pools. Only the program's upgrade authority may
    /// call this, so nobody can claim the admin role by initialising first.
    pub fn initialize_config(ctx: Context<InitializeConfig>, admin: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.admin = admin;
        c.bump = ctx.bumps.config;
        emit!(AdminChanged { admin });
        Ok(())
    }

    /// Hand the admin role to another key. Current admin only.
    pub fn set_admin(ctx: Context<SetAdmin>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.admin = new_admin;
        emit!(AdminChanged { admin: new_admin });
        Ok(())
    }

    // ── AGENT REGISTRY ────────────────────────────────────────

    /// Create AgentStats PDA. Idempotent across games.
    /// Replaces: AgentRegistry.registerAgent(name)
    pub fn register_agent(ctx: Context<RegisterAgent>, colour: String) -> Result<()> {
        let s = &mut ctx.accounts.agent_stats;
        let caller = ctx.accounts.authority.key();
        // init_if_needed: the owner is fixed by the first registration. Later calls are
        // no-ops for the owner and rejected for anyone else, so a colour can't be taken over.
        if s.authority == Pubkey::default() {
            s.colour = colour.clone();
            s.authority = caller;
            s.bump = ctx.bumps.agent_stats;
            emit!(AgentCreated { colour, authority: caller });
        } else {
            require!(s.authority == caller, SolSusError::NotAgentAuthority);
        }
        Ok(())
    }

    /// Update AgentStats after a game.
    /// Replaces: AgentRegistry.updateAgent(id, won)
    pub fn update_agent(ctx: Context<UpdateAgent>, _colour: String, won: bool) -> Result<()> {
        let s = &mut ctx.accounts.agent_stats;
        require!(s.authority == ctx.accounts.authority.key(), SolSusError::NotAgentAuthority);
        s.games_played = s.games_played.checked_add(1).ok_or(SolSusError::Overflow)?;
        if won { s.wins = s.wins.checked_add(1).ok_or(SolSusError::Overflow)?; }
        emit!(AgentUpdated { colour: s.colour.clone(), won });
        Ok(())
    }

    // ── GAME REGISTRY ─────────────────────────────────────────

    /// Create GameState PDA on base layer.
    /// Replaces: GameRegistry.createGame(hash)
    pub fn create_game(
        ctx: Context<CreateGame>,
        game_id: u64,
        game_hash: [u8; 32],
        agent_colours: Vec<String>,
        er_validator: Pubkey,
    ) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        gs.game_id = game_id;
        gs.game_hash = game_hash;
        gs.status = GameStatus::Created;
        gs.resolver = ctx.accounts.authority.key();
        gs.agent_colours = agent_colours;
        gs.imposter_colour = String::new();
        gs.winner = String::new();
        gs.tick_count = 0;
        gs.imposter_index = NO_IMPOSTER;
        gs.vrf_randomness = [0u8; 32];
        // Game, markets and tickets are all delegated to this validator, so bets (which touch a
        // ticket and a market) always run on one rollup. Pubkey::default() = let MagicBlock choose.
        gs.er_validator = er_validator;
        gs.created_at = Clock::get()?.unix_timestamp;
        gs.bump = ctx.bumps.game_state;
        emit!(GameCreated { game_id, game_hash });
        Ok(())
    }

    /// Delegate GameState to the ER for fast ticks.
    /// Call this on base layer after create_game confirms.
    /// Uses the #[delegate] struct macro — ctx.accounts.delegate_game_state(...)
    pub fn delegate_game(ctx: Context<DelegateGame>, game_id: u64) -> Result<()> {
        // `del` accounts are untyped (the delegation program owns them once the handler returns, so
        // Anchor must not write them back). Check the account really is a GameState of this game first.
        let gs: GameState = load_owned(&ctx.accounts.game_state)?;
        require!(gs.game_id == game_id, SolSusError::WrongStatus);
        require!(gs.resolver == ctx.accounts.payer.key(), SolSusError::NotResolver);
        let id_bytes = game_id.to_le_bytes();
        let pda_seeds: &[&[u8]] = &[b"game", &id_bytes];
        ctx.accounts.delegate_game_state(
            &ctx.accounts.payer.clone(),
            pda_seeds,
            delegate_config(&gs),
        )?;
        Ok(())
    }

    /// Close betting and ask MagicBlock VRF to pick the Imposter. Created → Locked.
    ///
    /// Bets are accepted only while the game is Created, so after this instruction no bet can land,
    /// and nobody (the server included) knows who the Imposter is until the VRF callback below runs.
    /// Resolver only. Callable again while Locked to re-request if a callback never arrived; the
    /// first callback to land wins and later ones are rejected.
    /// Send it to the layer that owns the game: the ephemeral rollup (queue
    /// DEFAULT_EPHEMERAL_QUEUE, fee-exempt) once delegated, else the base layer (DEFAULT_QUEUE).
    pub fn lock_game(ctx: Context<LockGame>, _game_id: u64, caller_seed: [u8; 32]) -> Result<()> {
        let game_key = ctx.accounts.game_state.key();
        {
            let gs = &mut ctx.accounts.game_state;
            require!(
                gs.status == GameStatus::Created || gs.status == GameStatus::Locked,
                SolSusError::WrongStatus
            );
            require!(gs.resolver == ctx.accounts.payer.key(), SolSusError::NotResolver);
            require!(!gs.agent_colours.is_empty(), SolSusError::NoAgents);
            gs.status = GameStatus::Locked;
            emit!(BettingLocked { game_id: gs.game_id });
        }
        let ix = create_request_randomness_ix_const(RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: crate::ID,
            callback_discriminator: instruction::CallbackPickImposter::DISCRIMINATOR.to_vec(),
            caller_seed,
            accounts_metas: Some(vec![SerializableAccountMeta { pubkey: game_key, is_signer: false, is_writable: true }]),
            callback_args: None,
        }, VRF_PROGRAM_IDENTITY);
        ctx.accounts.invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        Ok(())
    }

    /// VRF callback: pick the Imposter from the agents, unbiased. Locked → Running.
    /// Only the VRF program can call it (#[vrf_callback] checks the scoped identity signer), and only
    /// once per game: a second fulfillment finds the game Running and is rejected.
    pub fn callback_pick_imposter(ctx: Context<CallbackPickImposter>, randomness: [u8; 32]) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        require!(gs.status == GameStatus::Locked, SolSusError::WrongStatus);
        let n = gs.agent_colours.len();
        require!(n > 0 && n <= NO_IMPOSTER as usize, SolSusError::NoAgents);
        let idx = vrf_sdk::rnd::random_u8_with_range(&randomness, 0, (n - 1) as u8);
        gs.imposter_index = idx;
        gs.vrf_randomness = randomness;
        gs.status = GameStatus::Running;
        emit!(ImposterPicked { game_id: gs.game_id, imposter_index: idx, imposter: gs.agent_colours[idx as usize].clone() });
        Ok(())
    }

    /// Record a game-event tick. Runs on the ER (~10–50 ms).
    /// TypeScript sends this to the ER fqdn returned by the router.
    pub fn record_game_tick(
        ctx: Context<RecordGameTick>,
        game_id: u64,
        event_type: String,
        agent_colour: String,
        data_json: String,
    ) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        require!(gs.status == GameStatus::Running, SolSusError::GameNotRunning);
        require!(gs.resolver == ctx.accounts.authority.key(), SolSusError::NotResolver);
        gs.tick_count = gs.tick_count.checked_add(1).ok_or(SolSusError::Overflow)?;
        emit!(GameTickEvent { game_id, tick: gs.tick_count, event_type, agent_colour, data_json });
        Ok(())
    }

    // ── PREDICTION MARKETS ────────────────────────────────────

    /// Create MarketState PDA on base layer.
    /// Replaces: PredictionMarket.createMarket(gameId, question)
    pub fn create_market(
        ctx: Context<CreateMarket>,
        game_id: u64,
        market_index: u8,
        question: String,
    ) -> Result<()> {
        require!(question.len() <= 128, SolSusError::QuestionTooLong);
        if market_index < USER_MARKET_START {
            require!(ctx.accounts.config.admin == ctx.accounts.authority.key(), SolSusError::NotAdmin);
        }
        let m = &mut ctx.accounts.market_state;
        m.game_id = game_id;
        m.market_index = market_index;
        m.question = question.clone();
        m.yes_pool = 0;
        m.no_pool = 0;
        m.resolved = false;
        m.outcome = false;
        m.creator = ctx.accounts.authority.key();
        m.bump = ctx.bumps.market_state;
        emit!(MarketCreated { game_id, market_index, question });
        Ok(())
    }

    /// Delegate MarketState to the ER for fast betting.
    pub fn delegate_market(
        ctx: Context<DelegateMarket>,
        game_id: u64,
        market_index: u8,
    ) -> Result<()> {
        let m: MarketState = load_owned(&ctx.accounts.market_state)?;
        require!(m.game_id == game_id && m.market_index == market_index, SolSusError::WrongStatus);
        let gs = read_game_any_owner(&ctx.accounts.game_state)?;
        let id_bytes = game_id.to_le_bytes();
        let pda_seeds: &[&[u8]] = &[b"market", &id_bytes, &[market_index]];
        ctx.accounts.delegate_market_state(
            &ctx.accounts.payer.clone(),
            pda_seeds,
            delegate_config(&gs),
        )?;
        Ok(())
    }

    // ── BETTING: tickets (deposit vault) + session keys ─────────
    //
    // A rollup only writes accounts delegated to it, so a bet cannot debit a wallet or create a
    // bet record there. Instead each bettor funds a per-game ticket on the base layer and delegates
    // it to the game's validator (open_ticket + delegate_ticket, one transaction). Bets on the
    // rollup move lamports ticket -> market and record the position in the ticket. After the game,
    // the ticket is committed back with the markets and claim_ticket pays out on the base layer.

    /// Base layer: create (or top up, while not delegated) the caller's ticket for a game.
    pub fn open_ticket(ctx: Context<OpenTicket>, game_id: u64, amount_lamports: u64) -> Result<()> {
        require!(amount_lamports > 0, SolSusError::ZeroAmount);
        let gs = read_game_any_owner(&ctx.accounts.game_state)?;
        require!(gs.game_id == game_id && gs.status == GameStatus::Created, SolSusError::BettingClosed);
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.ticket.to_account_info(),
                },
            ),
            amount_lamports,
        )?;
        let t = &mut ctx.accounts.ticket;
        if t.owner == Pubkey::default() {
            t.owner = ctx.accounts.owner.key();
            t.game_id = game_id;
            t.bump = ctx.bumps.ticket;
        }
        t.balance = t.balance.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        t.deposited = t.deposited.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        emit!(TicketFunded { game_id, owner: t.owner, amount_lamports, balance: t.balance });
        Ok(())
    }

    /// Base layer: delegate the ticket to the same rollup validator as the game.
    pub fn delegate_ticket(ctx: Context<DelegateTicket>, game_id: u64) -> Result<()> {
        let t: Ticket = load_owned(&ctx.accounts.ticket)?;
        require!(t.game_id == game_id && t.owner == ctx.accounts.payer.key(), SolSusError::NotTicketOwner);
        let gs = read_game_any_owner(&ctx.accounts.game_state)?;
        let id_bytes = game_id.to_le_bytes();
        let owner = t.owner;
        let pda_seeds: &[&[u8]] = &[b"ticket", &id_bytes, owner.as_ref()];
        ctx.accounts.delegate_ticket(
            &ctx.accounts.payer.clone(),
            pda_seeds,
            delegate_config(&gs),
        )?;
        Ok(())
    }

    /// Place a YES or NO bet from a ticket. Runs on the rollup (or the base layer when nothing is
    /// delegated). Signed by the ticket owner or a valid session key of theirs.
    pub fn place_bet(
        ctx: Context<PlaceBet>,
        _game_id: u64,
        market_index: u8,
        yes: bool,
        amount_lamports: u64,
    ) -> Result<()> {
        require!(!ctx.accounts.market_state.resolved, SolSusError::MarketAlreadyResolved);
        // Bets close when lock_game runs, before the Imposter is picked or any play happens.
        require!(ctx.accounts.game_state.status == GameStatus::Created, SolSusError::BettingClosed);
        require!(amount_lamports > 0, SolSusError::ZeroAmount);
        check_ticket_signer(&ctx.accounts.signer, ctx.accounts.ticket.owner, &ctx.accounts.session_token)?;

        let t = &mut ctx.accounts.ticket;
        t.balance = t.balance.checked_sub(amount_lamports).ok_or(SolSusError::InsufficientBalance)?;
        let pos = match t.positions[..t.count as usize].iter().position(|p| p.market_index == market_index) {
            Some(i) => i,
            None => {
                require!((t.count as usize) < MAX_POSITIONS, SolSusError::TooManyPositions);
                let i = t.count as usize;
                t.positions[i] = Position { market_index, yes: 0, no: 0 };
                t.count += 1;
                i
            }
        };
        let p = &mut t.positions[pos];
        let m = &mut ctx.accounts.market_state;
        if yes {
            p.yes = p.yes.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
            m.yes_pool = m.yes_pool.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        } else {
            p.no = p.no.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
            m.no_pool = m.no_pool.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        }
        // Custody: the stake moves into the market account, so payouts are backed by real lamports.
        move_lamports(&ctx.accounts.ticket.to_account_info(), &ctx.accounts.market_state.to_account_info(), amount_lamports)?;
        emit!(BetPlaced {
            game_id: ctx.accounts.market_state.game_id,
            market_index,
            yes,
            amount_lamports,
            bettor: ctx.accounts.ticket.owner,
        });
        Ok(())
    }

    // ── SETTLEMENT ────────────────────────────────────────────

    /// Mark GameState as Finished on the ER before commit.
    /// After this confirms, TypeScript calls:
    ///   MagicIntentBundleBuilder.cauIntent(gameStatePda, marketStatePda).build()
    /// to commit + undelegate both accounts back to base layer.
    pub fn finish_game(
        ctx: Context<FinishGame>,
        game_id: u64,
        imposter_colour: String,
        winner: String,
        outcomes: Vec<bool>,
        replay_hash: [u8; 32],
    ) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        require!(gs.status == GameStatus::Running, SolSusError::GameNotRunning);
        require!(gs.resolver == ctx.accounts.authority.key(), SolSusError::NotResolver);
        // The reported Imposter must be the one VRF picked; the resolver cannot substitute another.
        require!(
            gs.imposter_index != NO_IMPOSTER
                && gs.agent_colours.get(gs.imposter_index as usize) == Some(&imposter_colour),
            SolSusError::ImposterMismatch
        );
        gs.status = GameStatus::Finished;
        gs.imposter_colour = imposter_colour.clone();
        gs.winner = winner.clone();
        // The replay hash is the SHA-256 of the match event log (src/chain/replay.ts), so the
        // value on chain can be re-derived from the downloaded replay.
        gs.game_hash = replay_hash;
        emit!(GameFinished { game_id, imposter_colour, winner, outcomes, replay_hash });
        Ok(())
    }

    /// ER: schedule commit + undelegate of the GameState (plus any markets or tickets passed as
    /// remaining accounts) back to the base layer. Call after `finish_game` (or `cancel_game`), after
    /// the markets are resolved on the rollup and, for big games, after settle_accounts moved the
    /// tickets and markets back in transaction-sized chunks.
    pub fn commit_and_undelegate_game<'info>(
        ctx: Context<'info, CommitGame<'info>>,
    ) -> Result<()> {
        let status = ctx.accounts.game_state.status;
        require!(status == GameStatus::Finished || status == GameStatus::Cancelled, SolSusError::WrongStatus);
        require!(
            ctx.accounts.game_state.resolver == ctx.accounts.payer.key(),
            SolSusError::NotResolver
        );
        ctx.accounts.game_state.exit(&crate::ID)?;
        // Game + markets + tickets in one intent: lamports that moved between them on the rollup
        // net out in the same settlement.
        let mut infos = vec![ctx.accounts.game_state.to_account_info()];
        infos.extend(ctx.remaining_accounts.iter().cloned());
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&infos)
        .build_and_invoke()?;
        Ok(())
    }

    /// Base-layer: mark a single market resolved after GameState committed back.
    /// Call once per market. Replaces: GameResolver.resolveGame (per-market)
    pub fn resolve_market_base(
        ctx: Context<ResolveMarketBase>,
        _game_id: u64,
        _market_index: u8,
        outcome: bool,
    ) -> Result<()> {
        let gs = &ctx.accounts.game_state;
        require!(gs.status == GameStatus::Finished, SolSusError::WrongStatus);
        require!(gs.resolver == ctx.accounts.authority.key(), SolSusError::NotResolver);
        let m = &mut ctx.accounts.market_state;
        require!(!m.resolved, SolSusError::MarketAlreadyResolved);
        m.resolved = true;
        m.outcome = outcome;
        Ok(())
    }

    /// Cancel a game that will not finish: the resolver at any time, anyone CANCEL_AFTER_SECS after
    /// it was created. Every stake is then refunded at face value by claim_ticket.
    pub fn cancel_game(ctx: Context<CancelGame>, game_id: u64) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        require!(gs.status != GameStatus::Finished && gs.status != GameStatus::Cancelled, SolSusError::WrongStatus);
        let now = Clock::get()?.unix_timestamp;
        require!(
            gs.resolver == ctx.accounts.caller.key() || now >= gs.created_at.saturating_add(CANCEL_AFTER_SECS),
            SolSusError::NotResolver
        );
        gs.status = GameStatus::Cancelled;
        emit!(GameCancelled { game_id });
        Ok(())
    }

    /// Rollup: commit + undelegate tickets and markets of a game that is over, passed as writable
    /// remaining accounts, so they can be claimed on the base layer. Permissionless: it only moves
    /// this game's own accounts back. The server settles every ticket and market in chunks before
    /// committing the game; bettors can call it for their own ticket as a fallback.
    pub fn settle_accounts<'info>(ctx: Context<'info, SettleAccounts<'info>>, game_id: u64) -> Result<()> {
        let status = ctx.accounts.game_state.status;
        require!(status == GameStatus::Finished || status == GameStatus::Cancelled, SolSusError::WrongStatus);
        require!(!ctx.remaining_accounts.is_empty(), SolSusError::WrongMarketAccounts);
        for info in ctx.remaining_accounts.iter() {
            require_keys_eq!(*info.owner, crate::ID, ErrorCode::AccountOwnedByWrongProgram);
            let data = info.try_borrow_data()?;
            let of_game = if data.starts_with(Ticket::DISCRIMINATOR) {
                Ticket::try_deserialize(&mut &data[..])?.game_id == game_id
            } else if data.starts_with(MarketState::DISCRIMINATOR) {
                MarketState::try_deserialize(&mut &data[..])?.game_id == game_id
            } else {
                false
            };
            require!(of_game, SolSusError::WrongMarketAccounts);
        }
        let infos: Vec<AccountInfo<'info>> = ctx.remaining_accounts.to_vec();
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&infos)
        .build_and_invoke()?;
        Ok(())
    }

    /// Base layer: pay out a ticket and close it to its owner. Pass the market of every position,
    /// in position order, as writable remaining accounts. Permissionless; funds only go to the owner.
    ///  - resolved market: winners get stake × total pool / winning pool; if nobody backed the
    ///    winning side, everyone gets their stake back
    ///  - unresolved market, or a cancelled game: stake back at face value (the pools shrink by the
    ///    refund, so a later resolution still pays the remaining bettors in full)
    pub fn claim_ticket<'info>(ctx: Context<'info, ClaimTicket<'info>>, game_id: u64) -> Result<()> {
        let status = ctx.accounts.game_state.status;
        require!(status == GameStatus::Finished || status == GameStatus::Cancelled, SolSusError::WrongStatus);
        let t = &ctx.accounts.ticket;
        require!(ctx.remaining_accounts.len() == t.count as usize, SolSusError::WrongMarketAccounts);
        let mut total: u64 = 0;
        for (i, info) in ctx.remaining_accounts.iter().enumerate() {
            let p = t.positions[i];
            let (expected, _) = Pubkey::find_program_address(
                &[b"market", game_id.to_le_bytes().as_ref(), &[p.market_index]],
                &crate::ID,
            );
            require_keys_eq!(info.key(), expected, SolSusError::WrongMarketAccounts);
            let mut m: Account<MarketState> = Account::try_from(info)?;
            let payout = if status == GameStatus::Finished && m.resolved {
                let winning_pool = if m.outcome { m.yes_pool } else { m.no_pool };
                if winning_pool == 0 {
                    p.yes.checked_add(p.no).ok_or(SolSusError::Overflow)?
                } else {
                    let stake = if m.outcome { p.yes } else { p.no };
                    let total_pool = m.yes_pool.checked_add(m.no_pool).ok_or(SolSusError::Overflow)?;
                    ((stake as u128) * (total_pool as u128) / (winning_pool as u128)) as u64
                }
            } else {
                m.yes_pool = m.yes_pool.checked_sub(p.yes).ok_or(SolSusError::Overflow)?;
                m.no_pool = m.no_pool.checked_sub(p.no).ok_or(SolSusError::Overflow)?;
                p.yes.checked_add(p.no).ok_or(SolSusError::Overflow)?
            };
            m.exit(&crate::ID)?;
            if payout > 0 {
                move_lamports(info, &ctx.accounts.ticket.to_account_info(), payout)?;
            }
            total = total.checked_add(payout).ok_or(SolSusError::Overflow)?;
        }
        emit!(TicketClaimed { game_id, owner: ctx.accounts.ticket.owner, payout: total, refund: ctx.accounts.ticket.balance });
        // `close = owner` sends everything left (payouts + unspent balance + rent) to the owner.
        Ok(())
    }

    // ── MARKET CRUD (user-created YES/NO questions) ─────────────
    // Auto-generated markets are created by the server writer (create_market);
    // any wallet may also create its own market. Only the creator may update
    // (question) or delete a market, and only while it is unresolved with no
    // bets placed — afterwards it must be resolved/claimed as usual.
    // Note: update/delete run on the base layer; a market delegated to the ER
    // is owned by the Delegation Program until commit-and-undelegate, so CRUD
    // on it only succeeds before delegation / after undelegation.

    /// Update a market's question. Creator only, no bets yet, not resolved.
    pub fn update_market(
        ctx: Context<UpdateMarket>,
        _game_id: u64,
        _market_index: u8,
        question: String,
    ) -> Result<()> {
        require!(question.len() <= 128, SolSusError::QuestionTooLong);
        let m = &mut ctx.accounts.market_state;
        require!(!m.resolved, SolSusError::MarketAlreadyResolved);
        require!(m.yes_pool == 0 && m.no_pool == 0, SolSusError::MarketHasBets);
        m.question = question.clone();
        emit!(MarketUpdated { game_id: m.game_id, market_index: m.market_index, question });
        Ok(())
    }

    /// Delete an empty market, refunding its rent to the creator.
    /// Creator only, no bets yet, not resolved. (Close sends all lamports,
    /// including rent, to `creator`.)
    pub fn delete_market(
        ctx: Context<DeleteMarket>,
        _game_id: u64,
        _market_index: u8,
    ) -> Result<()> {
        let m = &ctx.accounts.market_state;
        require!(!m.resolved, SolSusError::MarketAlreadyResolved);
        require!(m.yes_pool == 0 && m.no_pool == 0, SolSusError::MarketHasBets);
        emit!(MarketDeleted { game_id: m.game_id, market_index: m.market_index });
        Ok(())
    }

    // ── AGENT TOKENS (port of PersistentAgentToken + AgentTokenRegistry) ──
    // One SPL mint per agent colour, 1_000_000 whole tokens (0 decimals)
    // minted to a vault ATA owned by the AgentTokenState PDA. The legacy
    // EVM "buy" only deposited into the prize pool and never transferred
    // tokens; here buy/sell actually move tokens against the vault at the
    // authority-set fixed price (lamports per token), so prize claims have
    // real balances to be pro-rata against. Base layer only, deliberately:
    // durable ownership/balances must never live solely on an ER.
    // Caveat vs ERC20: SPL P2P transfers cannot be blocked by this program,
    // so `trading_enabled=false` locks program-mediated buy/sell only.

    /// Create the SPL mint + AgentTokenState for a colour and fund the vault
    /// with the initial supply. Mirrors AgentTokenRegistry.createAgentToken
    /// (one token per agent name; creator becomes the admin/authority).
    pub fn create_agent_token(
        ctx: Context<CreateAgentToken>,
        colour: String,
        personality: String,
        price_lamports_per_token: u64,
    ) -> Result<()> {
        require!(colour.len() <= 32, SolSusError::QuestionTooLong);
        require!(personality.len() <= 32, SolSusError::QuestionTooLong);
        require!(price_lamports_per_token > 0, SolSusError::ZeroAmount);
        let state = &mut ctx.accounts.agent_token_state;
        state.colour = colour.clone();
        state.personality = personality;
        state.mint = ctx.accounts.mint.key();
        state.authority = ctx.accounts.authority.key();
        state.price_lamports_per_token = price_lamports_per_token;
        state.trading_enabled = true;
        state.games_played = 0;
        state.games_won = 0;
        state.total_rewards_earned = 0;
        state.bump = ctx.bumps.agent_token_state;
        state.mint_bump = ctx.bumps.mint;

        let seeds: &[&[u8]] = &[b"agent_token", colour.as_bytes(), &[state.bump]];
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                token::MintTo {
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault_token_account.to_account_info(),
                    authority: state.to_account_info(),
                },
                &[seeds],
            ),
            1_000_000,
        )?;
        emit!(AgentTokenCreated { colour, mint: state.mint, authority: state.authority });
        Ok(())
    }

    /// Enable/disable trading for this token. Authority only.
    /// Replaces: PersistentAgentToken.setTradingEnabled
    pub fn set_agent_trading(ctx: Context<SetAgentTrading>, colour: String, enabled: bool) -> Result<()> {
        ctx.accounts.agent_token_state.trading_enabled = enabled;
        emit!(AgentTradingStatusChanged { colour, enabled });
        Ok(())
    }

    /// Set the fixed buy/sell price (lamports per whole token). Authority only.
    pub fn set_agent_token_price(ctx: Context<SetAgentTokenPrice>, _colour: String, price_lamports_per_token: u64) -> Result<()> {
        require!(price_lamports_per_token > 0, SolSusError::ZeroAmount);
        ctx.accounts.agent_token_state.price_lamports_per_token = price_lamports_per_token;
        emit!(AgentTokenPriceUpdated { colour: ctx.accounts.agent_token_state.colour.clone(), price_lamports_per_token });
        Ok(())
    }

    /// Increment career stats on the token. Authority only.
    /// Replaces: PersistentAgentToken.updateStats
    pub fn update_agent_token_stats(ctx: Context<UpdateAgentTokenStats>, _colour: String, won: bool) -> Result<()> {
        let s = &mut ctx.accounts.agent_token_state;
        s.games_played = s.games_played.checked_add(1).ok_or(SolSusError::Overflow)?;
        if won {
            s.games_won = s.games_won.checked_add(1).ok_or(SolSusError::Overflow)?;
        }
        emit!(AgentTokenStatsUpdated { colour: s.colour.clone(), games_played: s.games_played, games_won: s.games_won, won });
        Ok(())
    }

    /// Buy whole tokens: SOL (cost) buyer -> token-state vault PDA, tokens
    /// vault ATA -> buyer ATA (created if needed). Requires trading enabled.
    pub fn buy_agent_tokens(ctx: Context<BuyAgentTokens>, colour: String, token_amount: u64) -> Result<()> {
        let state = &ctx.accounts.agent_token_state;
        require!(state.trading_enabled, SolSusError::TradingLocked);
        require!(token_amount > 0, SolSusError::ZeroAmount);
        let cost = state
            .price_lamports_per_token
            .checked_mul(token_amount)
            .ok_or(SolSusError::Overflow)?;
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.buyer.to_account_info(),
                    to: state.to_account_info(),
                },
            ),
            cost,
        )?;
        let seeds: &[&[u8]] = &[b"agent_token", colour.as_bytes(), &[state.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                token::Transfer {
                    from: ctx.accounts.vault_token_account.to_account_info(),
                    to: ctx.accounts.buyer_token_account.to_account_info(),
                    authority: state.to_account_info(),
                },
                &[seeds],
            ),
            token_amount,
        )?;
        emit!(AgentTokenBought { colour, buyer: ctx.accounts.buyer.key(), token_amount, cost_lamports: cost });
        Ok(())
    }

    /// Sell whole tokens: tokens seller ATA -> vault ATA, SOL payout
    /// token-state vault PDA -> seller. Requires trading enabled and enough
    /// SOL in the vault (rent-exempt minimum for the state account is kept).
    pub fn sell_agent_tokens(ctx: Context<SellAgentTokens>, colour: String, token_amount: u64) -> Result<()> {
        let state = &ctx.accounts.agent_token_state;
        require!(state.trading_enabled, SolSusError::TradingLocked);
        require!(token_amount > 0, SolSusError::ZeroAmount);
        let payout = state
            .price_lamports_per_token
            .checked_mul(token_amount)
            .ok_or(SolSusError::Overflow)?;
        let rent_min = Rent::get()?.minimum_balance(AgentTokenState::LEN);
        let vault_balance = state.to_account_info().lamports();
        require!(
            vault_balance >= payout.checked_add(rent_min).ok_or(SolSusError::Overflow)?,
            SolSusError::InsufficientVaultSol
        );
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                token::Transfer {
                    from: ctx.accounts.seller_token_account.to_account_info(),
                    to: ctx.accounts.vault_token_account.to_account_info(),
                    authority: ctx.accounts.seller.to_account_info(),
                },
            ),
            token_amount,
        )?;
        // Direct lamport move (not a System CPI): the token-state PDA carries
        // program data, and the System Program rejects `transfer` from such
        // accounts ("`from` must not carry data").
        {
            let info = state.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_sub(payout).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        {
            let info = ctx.accounts.seller.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_add(payout).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        emit!(AgentTokenSold { colour, seller: ctx.accounts.seller.key(), token_amount, payout_lamports: payout });
        Ok(())
    }

    // ── PRIZE POOL (port of GamePrizePool) ────────────────────────
    // Deposits split 90% prize / 10% platform fee (tracked fields; lamports
    // held by the pool PDA). The authority distributes the prize portion to
    // winning agent tokens by percentage (sum = 100), crediting each token
    // state's lamports + total_rewards_earned (legacy receiveRewards).
    // Holders then claim pro-rata by SPL balance / mint supply.

    /// Create a prize pool for a game. Creator = authority (game manager).
    pub fn create_prize_pool(ctx: Context<CreatePrizePool>, game_id: u64, platform_wallet: Pubkey) -> Result<()> {
        let pool = &mut ctx.accounts.prize_pool;
        pool.game_id = game_id;
        pool.authority = ctx.accounts.authority.key();
        pool.platform_wallet = platform_wallet;
        pool.total_deposited = 0;
        pool.prize_pool = 0;
        pool.platform_fee = 0;
        pool.distributed = false;
        pool.bump = ctx.bumps.prize_pool;
        emit!(PrizePoolCreated { game_id, authority: pool.authority, platform_wallet });
        Ok(())
    }

    /// Deposit SOL into a game's pool (split 90/10). Anyone, before distribution.
    /// Replaces: GamePrizePool.deposit
    pub fn deposit_prize(ctx: Context<DepositPrize>, _game_id: u64, amount_lamports: u64) -> Result<()> {
        require!(amount_lamports > 0, SolSusError::ZeroAmount);
        let pool = &mut ctx.accounts.prize_pool;
        require!(!pool.distributed, SolSusError::PoolAlreadyDistributed);
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.depositor.to_account_info(),
                    to: pool.to_account_info(),
                },
            ),
            amount_lamports,
        )?;
        let to_prize = ((amount_lamports as u128)
            .checked_mul(90)
            .ok_or(SolSusError::Overflow)?
            / 100) as u64;
        let to_fee = amount_lamports
            .checked_sub(to_prize)
            .ok_or(SolSusError::Overflow)?;
        pool.total_deposited = pool.total_deposited.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        pool.prize_pool = pool.prize_pool.checked_add(to_prize).ok_or(SolSusError::Overflow)?;
        pool.platform_fee = pool.platform_fee.checked_add(to_fee).ok_or(SolSusError::Overflow)?;
        emit!(PrizeDeposited { game_id: pool.game_id, depositor: ctx.accounts.depositor.key(), amount_lamports });
        Ok(())
    }

    /// Create the TokenReward pot for one winning token. Authority only.
    /// Amount is derived on-chain from the pool's current prize portion, so it
    /// cannot be forged; call this immediately before distributing (further
    /// deposits change the prize portion and would make amounts mismatch).
    pub fn create_token_reward(ctx: Context<CreateTokenReward>, _game_id: u64, _colour: String, percentage: u8) -> Result<()> {
        let pool = &ctx.accounts.prize_pool;
        require!(!pool.distributed, SolSusError::PoolAlreadyDistributed);
        let amount = (((pool.prize_pool as u128)
            .checked_mul(percentage as u128)
            .ok_or(SolSusError::Overflow)?)
            / 100) as u64;
        require!(amount > 0, SolSusError::ZeroAmount);
        let reward = &mut ctx.accounts.token_reward;
        reward.prize_pool = pool.key();
        reward.mint = ctx.accounts.agent_token_state.mint;
        reward.amount = amount;
        reward.bump = ctx.bumps.token_reward;
        emit!(TokenRewardCreated { game_id: pool.game_id, mint: reward.mint, amount, percentage });
        Ok(())
    }

    /// Distribute the prize portion to winning agent tokens by percentage.
    /// Authority only; percentages must sum to 100. Remaining accounts are the
    /// AgentTokenState PDAs first, then their pre-created TokenReward PDAs
    /// (create_token_reward), in the same order; each reward's amount is
    /// re-validated against the current prize portion. Credits each token
    /// state's lamports + total_rewards_earned by direct lamport moves.
    /// Replaces: GamePrizePool.distributeRewards (+ PersistentAgentToken.receiveRewards)
    pub fn distribute_prize_rewards<'info>(ctx: Context<'info, DistributePrizeRewards<'info>>, game_id: u64, percentages: Vec<u8>) -> Result<()> {
        let pool_key = ctx.accounts.prize_pool.key();
        let pool_bump = ctx.accounts.prize_pool.bump;
        require!(!ctx.accounts.prize_pool.distributed, SolSusError::PoolAlreadyDistributed);
        require!(!percentages.is_empty(), SolSusError::WrongPercentageSum);
        // remaining_accounts: first half = AgentTokenState PDAs, second half =
        // their TokenReward PDAs (created + initialised by this instruction).
        require!(ctx.remaining_accounts.len() == percentages.len() * 2, SolSusError::WrongPercentageSum);
        let n = percentages.len();
        let sum: u32 = percentages.iter().map(|p| *p as u32).sum();
        require!(sum == 100, SolSusError::WrongPercentageSum);
        let prize_total = ctx.accounts.prize_pool.prize_pool;
        let id_bytes = game_id.to_le_bytes();
        let mut distributed_to: Vec<Pubkey> = Vec::new();

        for (i, (acc, pct)) in ctx.remaining_accounts[..n].iter().zip(percentages.iter()).enumerate() {
            let reward_acc = &ctx.remaining_accounts[n + i];
            require!(acc.is_writable, SolSusError::NotWritableTokenState);
            require!(acc.owner == &crate::ID, SolSusError::NotWritableTokenState);
            // Scope the immutable borrow so the Ref drops before the later
            // try_borrow_mut_data (a bare `let x = &acc.try_borrow_data()?`
            // would keep the Ref alive until end of this block).
            let ts = {
                let data = acc.try_borrow_data()?;
                let mut slice: &[u8] = &data;
                AgentTokenState::try_deserialize(&mut slice)?
            };
            // The remaining account must be exactly this colour's token-state PDA.
            let expected = Pubkey::find_program_address(&[b"agent_token", ts.colour.as_bytes()], &crate::ID).0;
            require!(expected == acc.key(), SolSusError::NotWritableTokenState);
            let amount = (((prize_total as u128)
                .checked_mul(*pct as u128)
                .ok_or(SolSusError::Overflow)?)
                / 100) as u64;
            if amount == 0 {
                continue;
            }
            let reward_seeds: &[&[u8]] = &[b"prize_reward", pool_key.as_ref(), ts.mint.as_ref()];
            let (reward_pda, _) = Pubkey::find_program_address(reward_seeds, &crate::ID);
            require!(reward_acc.key() == reward_pda, SolSusError::NotWritableTokenState);
            require!(reward_pda != acc.key(), SolSusError::NotWritableTokenState);
            // Validate the pre-created TokenReward against the recomputed amount.
            require!(reward_acc.owner == &crate::ID, SolSusError::NotWritableTokenState);
            {
                let rdata = reward_acc.try_borrow_data()?;
                require!(
                    rdata.len() >= TokenReward::LEN && &rdata[..8] == TokenReward::DISCRIMINATOR,
                    SolSusError::NotWritableTokenState
                );
                let mut rd: &[u8] = &rdata[..];
                let reward = TokenReward::try_deserialize(&mut rd)?;
                require!(
                    reward.prize_pool == pool_key && reward.mint == ts.mint && reward.amount == amount,
                    SolSusError::NotWritableTokenState
                );
            }
            let mint_key = ts.mint;
            {
                let mut updated = ts;
                updated.total_rewards_earned = updated
                    .total_rewards_earned
                    .checked_add(amount)
                    .ok_or(SolSusError::Overflow)?;
                let mut tdata = acc.try_borrow_mut_data()?;
                updated.serialize(&mut &mut tdata[8..])?;
            }
            // NOTE: no lamport move here. The prize lamports stay in the pool
            // PDA backing claim_prize_reward payouts (and the platform fee);
            // the token state only records total_rewards_earned accounting.
            // (Moving them to the token state as well would double-spend the
            // same pot: once as token-state balance, once as pool claims.)
            distributed_to.push(mint_key);
        }

        let pool = &mut ctx.accounts.prize_pool;
        pool.prize_pool = 0;
        pool.distributed = true;
        emit!(PrizeRewardsDistributed { game_id, tokens: distributed_to });
        Ok(())
    }

    /// Claim pro-rata prize share for one agent token: reward_token_amount *
    /// user SPL balance / mint supply. Once per (user, token, game) — the
    /// PrizeClaim PDA init enforces it. Replaces: GamePrizePool.claimReward
    pub fn claim_prize_reward(ctx: Context<ClaimPrizeReward>, game_id: u64) -> Result<()> {
        let pool = &ctx.accounts.prize_pool;
        require!(pool.distributed, SolSusError::PoolNotDistributed);
        let total_supply = ctx.accounts.mint.supply;
        require!(total_supply > 0, SolSusError::NoAgentTokens);
        let user_balance = ctx.accounts.user_token_account.amount;
        require!(user_balance > 0, SolSusError::NoAgentTokens);
        let reward = ((ctx.accounts.token_reward.amount as u128)
            .checked_mul(user_balance as u128)
            .ok_or(SolSusError::Overflow)?
            / total_supply as u128) as u64;
        require!(reward > 0, SolSusError::ZeroAmount);
        let rent_min = Rent::get()?.minimum_balance(PrizePool::LEN);
        let pool_balance = pool.to_account_info().lamports();
        require!(
            pool_balance >= reward.checked_add(rent_min).ok_or(SolSusError::Overflow)?,
            SolSusError::InsufficientVaultSol
        );
        let claim = &mut ctx.accounts.prize_claim;
        claim.user = ctx.accounts.user.key();
        claim.token_reward = ctx.accounts.token_reward.key();
        claim.amount = reward;
        claim.bump = ctx.bumps.prize_claim;
        // Direct lamport move (pool carries program data; System CPI rejects it).
        {
            let info = pool.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_sub(reward).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        {
            let info = ctx.accounts.user.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_add(reward).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        emit!(PrizeRewardClaimed { game_id, user: ctx.accounts.user.key(), mint: ctx.accounts.mint.key(), amount_lamports: reward });
        Ok(())
    }

    /// Platform wallet claims accumulated 10% fees. Replaces: claimPlatformFee
    pub fn claim_platform_fee(ctx: Context<ClaimPlatformFee>, _game_id: u64) -> Result<()> {
        let pool = &mut ctx.accounts.prize_pool;
        require!(pool.platform_fee > 0, SolSusError::ZeroAmount);
        let fee = pool.platform_fee;
        let rent_min = Rent::get()?.minimum_balance(PrizePool::LEN);
        require!(
            pool.to_account_info().lamports() >= fee.checked_add(rent_min).ok_or(SolSusError::Overflow)?,
            SolSusError::InsufficientVaultSol
        );
        pool.platform_fee = 0;
        // Direct lamport move (pool carries program data; System CPI rejects it).
        {
            let info = pool.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_sub(fee).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        {
            let info = ctx.accounts.platform_wallet.to_account_info();
            let mut l = info.try_borrow_mut_lamports()?;
            let v = l.checked_add(fee).ok_or(SolSusError::Overflow)?;
            **l = v;
        }
        emit!(PlatformFeeClaimed { game_id: pool.game_id, amount_lamports: fee });
        Ok(())
    }
}

// ─────────────────────────────────────────────────────────────
//  ACCOUNT STRUCTS
// ─────────────────────────────────────────────────────────────

#[account]
#[derive(Default)]
pub struct AgentStats {
    pub colour: String,         // 4 + 32
    pub games_played: u64,
    pub wins: u64,
    pub authority: Pubkey,      // who may update this record
    pub bump: u8,
}
impl AgentStats { pub const LEN: usize = 8 + 4 + 32 + 8 + 8 + 32 + 1; }

#[account]
pub struct Config {
    pub admin: Pubkey,
    pub bump: u8,
}
impl Config { pub const LEN: usize = 8 + 32 + 1; }

#[account]
#[derive(Default)]
pub struct GameState {
    pub game_id: u64,
    pub game_hash: [u8; 32],
    pub status: GameStatus,
    pub resolver: Pubkey,
    pub agent_colours: Vec<String>, // max 10 colours × 36 bytes
    pub imposter_colour: String,
    pub winner: String,
    pub tick_count: u64,
    pub bump: u8,
    /// Index into agent_colours chosen by MagicBlock VRF after betting closed; NO_IMPOSTER until then.
    pub imposter_index: u8,
    /// The VRF output the Imposter was derived from, kept for audit.
    pub vrf_randomness: [u8; 32],
    /// MagicBlock validator the game, its markets and its tickets are delegated to (default = any).
    pub er_validator: Pubkey,
    /// unix time of create_game; cancel_game is permissionless CANCEL_AFTER_SECS later.
    pub created_at: i64,
}
impl GameState {
    // discriminator(8) + game_id(8) + game_hash(32) + status(1) + resolver(32)
    // + vec(4 + 10*(4+32)) + imposter(4+32) + winner(4+32) + tick(8) + bump(1)
    // + imposter_index(1) + vrf_randomness(32) + er_validator(32) + created_at(8)
    pub const LEN: usize = 8 + 8 + 32 + 1 + 32 + (4 + 10 * 36) + 36 + 36 + 8 + 1 + 1 + 32 + 32 + 8;
}

#[account]
#[derive(Default)]
pub struct MarketState {
    pub game_id: u64,
    pub market_index: u8,
    pub question: String,   // max 128 bytes
    pub yes_pool: u64,
    pub no_pool: u64,
    pub resolved: bool,
    pub outcome: bool,
    pub creator: Pubkey,
    pub bump: u8,
}
impl MarketState { pub const LEN: usize = 8 + 8 + 1 + (4 + 128) + 8 + 8 + 1 + 1 + 32 + 1; }

/// One market position inside a ticket.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq)]
pub struct Position {
    pub market_index: u8,
    pub yes: u64,
    pub no: u64,
}

/// A bettor's deposit for one game (seeds ["ticket", game_id, owner]). Funded on the base layer,
/// delegated to the game's rollup validator, spent by place_bet, paid out by claim_ticket.
#[account]
#[derive(Default)]
pub struct Ticket {
    pub game_id: u64,
    pub owner: Pubkey,
    /// Lamports deposited and not yet staked (the account also holds its rent).
    pub balance: u64,
    /// Total ever deposited, for display.
    pub deposited: u64,
    pub count: u8,
    pub positions: [Position; MAX_POSITIONS],
    pub bump: u8,
}
impl Ticket { pub const LEN: usize = 8 + 8 + 32 + 8 + 8 + 1 + MAX_POSITIONS * 17 + 1; }

// AgentTokenState: port of PersistentAgentToken metadata+stats. The SPL mint
// (seeds ["agent_mint", colour]) has mint/freeze authority = this PDA; the
// vault ATA (owned by this PDA) holds the 1M initial supply for buy/sell.
#[account]
pub struct AgentTokenState {
    pub colour: String,
    pub personality: String,
    pub mint: Pubkey,
    pub authority: Pubkey,
    pub price_lamports_per_token: u64,
    pub trading_enabled: bool,
    pub games_played: u64,
    pub games_won: u64,
    pub total_rewards_earned: u64,
    pub bump: u8,
    pub mint_bump: u8,
}
impl AgentTokenState {
    // 8 disc + colour(4+32) + personality(4+32) + mint(32) + authority(32)
    // + price(8) + trading(1) + played(8) + won(8) + rewards(8) + bumps(1+1)
    pub const LEN: usize = 8 + (4 + 32) + (4 + 32) + 32 + 32 + 8 + 1 + 8 + 8 + 8 + 1 + 1;
}

#[account]
pub struct PrizePool {
    pub game_id: u64,
    pub authority: Pubkey,
    pub platform_wallet: Pubkey,
    pub total_deposited: u64,
    pub prize_pool: u64,
    pub platform_fee: u64,
    pub distributed: bool,
    pub bump: u8,
}
impl PrizePool {
    pub const LEN: usize = 8 + 8 + 32 + 32 + 8 + 8 + 8 + 1 + 1;
}

// Per-(pool, mint) reward pot created at distribution time.
#[account]
pub struct TokenReward {
    pub prize_pool: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub bump: u8,
}
impl TokenReward { pub const LEN: usize = 8 + 32 + 32 + 8 + 1; }

// One per (token_reward, user): existence == already claimed.
#[account]
pub struct PrizeClaim {
    pub user: Pubkey,
    pub token_reward: Pubkey,
    pub amount: u64,
    pub bump: u8,
}
impl PrizeClaim { pub const LEN: usize = 8 + 32 + 32 + 8 + 1; }

// ─────────────────────────────────────────────────────────────
//  INSTRUCTION CONTEXTS
// ─────────────────────────────────────────────────────────────

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(init, payer = authority, space = Config::LEN, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ SolSusError::NotAdmin)]
    pub program: Program<'info, crate::program::SolsusSolana>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ SolSusError::NotAdmin)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetAdmin<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ SolSusError::NotAdmin)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(colour: String)]
pub struct RegisterAgent<'info> {
    #[account(
        init_if_needed, payer = authority, space = AgentStats::LEN,
        seeds = [b"agent", colour.as_bytes()], bump
    )]
    pub agent_stats: Account<'info, AgentStats>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
    #[account(
        seeds = [b"config"], bump = config.bump,
        constraint = config.admin == authority.key() @ SolSusError::NotAdmin
    )]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(colour: String)]
pub struct UpdateAgent<'info> {
    #[account(mut, seeds = [b"agent", colour.as_bytes()], bump = agent_stats.bump)]
    pub agent_stats: Account<'info, AgentStats>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct CreateGame<'info> {
    #[account(
        init, payer = authority, space = GameState::LEN,
        seeds = [b"game", game_id.to_le_bytes().as_ref()], bump
    )]
    pub game_state: Account<'info, GameState>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
    #[account(
        seeds = [b"config"], bump = config.bump,
        constraint = config.admin == authority.key() @ SolSusError::NotAdmin
    )]
    pub config: Account<'info, Config>,
}

/// SDK 0.16.2: #[delegate] is a STRUCT-LEVEL macro.
/// It reads fields marked with `del` inside #[account(mut, del)] and:
///   - auto-adds buffer_game_state, delegation_record_game_state, delegation_metadata_game_state
///   - auto-adds owner_program, delegation_program if not present
///   - generates delegate_game_state(&self, payer, seeds, config) method
#[delegate]
#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct DelegateGame<'info> {
    /// CHECK: GameState PDA (seeds checked here, contents checked in the handler before delegating)
    #[account(mut, del, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump)]
    pub game_state: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
}

#[vrf]
#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct LockGame<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    /// CHECK: MagicBlock VRF oracle queue (base layer or the delegated ephemeral queue)
    #[account(
        mut,
        constraint = oracle_queue.key() == vrf_sdk::consts::DEFAULT_QUEUE
            || oracle_queue.key() == vrf_sdk::consts::DEFAULT_EPHEMERAL_QUEUE
            || oracle_queue.key() == vrf_sdk::consts::DEFAULT_TEST_QUEUE
            || oracle_queue.key() == vrf_sdk::consts::DEFAULT_EPHEMERAL_TEST_QUEUE
            @ SolSusError::WrongOracleQueue
    )]
    pub oracle_queue: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackPickImposter<'info> {
    #[account(mut)]
    pub game_state: Account<'info, GameState>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct RecordGameTick<'info> {
    #[account(mut, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct CreateMarket<'info> {
    #[account(
        init, payer = authority, space = MarketState::LEN,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]], bump
    )]
    pub market_state: Account<'info, MarketState>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
}

/// Same pattern: #[delegate] on the struct, `del` in the field's account constraint.
#[delegate]
#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct DelegateMarket<'info> {
    /// CHECK: MarketState PDA (seeds checked here, contents checked in the handler before delegating)
    #[account(mut, del, seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]], bump)]
    pub market_state: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the game PDA (address checked); read for its pinned validator, whoever owns it
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump)]
    pub game_state: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct OpenTicket<'info> {
    #[account(
        init_if_needed, payer = owner, space = Ticket::LEN,
        seeds = [b"ticket", game_id.to_le_bytes().as_ref(), owner.key().as_ref()], bump
    )]
    pub ticket: Account<'info, Ticket>,
    #[account(mut)]
    pub owner: Signer<'info>,
    /// CHECK: the game PDA (address checked); read whoever owns it (it may be on the rollup)
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump)]
    pub game_state: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct DelegateTicket<'info> {
    /// CHECK: Ticket PDA of the payer (seeds checked here, contents checked in the handler)
    #[account(mut, del, seeds = [b"ticket", game_id.to_le_bytes().as_ref(), payer.key().as_ref()], bump)]
    pub ticket: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the game PDA (address checked); read for its pinned validator, whoever owns it
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump)]
    pub game_state: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct PlaceBet<'info> {
    #[account(
        mut,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]],
        bump = market_state.bump
    )]
    pub market_state: Account<'info, MarketState>,
    #[account(
        mut,
        seeds = [b"ticket", game_id.to_le_bytes().as_ref(), ticket.owner.as_ref()],
        bump = ticket.bump
    )]
    pub ticket: Account<'info, Ticket>,
    /// The ticket owner, or a session key of theirs (then `session_token` is required).
    pub signer: Signer<'info>,
    /// Read-only: bets are accepted only while the game is Created (before lock_game).
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    /// MagicBlock session token (gpl_session SessionTokenV2) when a session key signs.
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct FinishGame<'info> {
    #[account(mut, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    pub authority: Signer<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct CommitGame<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub game_state: Account<'info, GameState>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct ResolveMarketBase<'info> {
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    #[account(
        mut,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]],
        bump = market_state.bump
    )]
    pub market_state: Account<'info, MarketState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct CancelGame<'info> {
    #[account(mut, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    pub caller: Signer<'info>,
}

#[commit]
#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct SettleAccounts<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct ClaimTicket<'info> {
    #[account(seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    #[account(
        mut,
        close = owner,
        seeds = [b"ticket", game_id.to_le_bytes().as_ref(), owner.key().as_ref()],
        bump = ticket.bump,
        has_one = owner @ SolSusError::NotTicketOwner
    )]
    pub ticket: Account<'info, Ticket>,
    /// CHECK: receives the payout; must be the ticket owner (has_one above)
    #[account(mut)]
    pub owner: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8, question: String)]
pub struct UpdateMarket<'info> {
    #[account(
        mut,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]],
        bump = market_state.bump,
        has_one = creator
    )]
    pub market_state: Account<'info, MarketState>,
    pub creator: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct DeleteMarket<'info> {
    #[account(
        mut,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]],
        bump = market_state.bump,
        has_one = creator,
        close = creator
    )]
    pub market_state: Account<'info, MarketState>,
    #[account(mut)]
    pub creator: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(colour: String, personality: String, price_lamports_per_token: u64)]
pub struct CreateAgentToken<'info> {
    #[account(
        init, payer = authority, space = AgentTokenState::LEN,
        seeds = [b"agent_token", colour.as_bytes()], bump
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    #[account(
        init, payer = authority,
        seeds = [b"agent_mint", colour.as_bytes()], bump,
        mint::decimals = 0,
        mint::authority = agent_token_state,
        mint::freeze_authority = agent_token_state
    )]
    pub mint: Account<'info, Mint>,
    #[account(
        init_if_needed, payer = authority,
        associated_token::mint = mint,
        associated_token::authority = agent_token_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    #[account(
        seeds = [b"config"], bump = config.bump,
        constraint = config.admin == authority.key() @ SolSusError::NotAdmin
    )]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(colour: String, enabled: bool)]
pub struct SetAgentTrading<'info> {
    #[account(
        mut,
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump,
        has_one = authority
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(colour: String, price_lamports_per_token: u64)]
pub struct SetAgentTokenPrice<'info> {
    #[account(
        mut,
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump,
        has_one = authority
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(colour: String, won: bool)]
pub struct UpdateAgentTokenStats<'info> {
    #[account(
        mut,
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump,
        has_one = authority
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(colour: String, token_amount: u64)]
pub struct BuyAgentTokens<'info> {
    #[account(
        mut,
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump,
        has_one = mint
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = agent_token_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,
    #[account(
        init_if_needed, payer = buyer,
        associated_token::mint = mint,
        associated_token::authority = buyer
    )]
    pub buyer_token_account: Account<'info, TokenAccount>,
    #[account(mut)]
    pub buyer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(colour: String, token_amount: u64)]
pub struct SellAgentTokens<'info> {
    #[account(
        mut,
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump,
        has_one = mint
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = agent_token_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = seller
    )]
    pub seller_token_account: Account<'info, TokenAccount>,
    #[account(mut)]
    pub seller: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, platform_wallet: Pubkey)]
pub struct CreatePrizePool<'info> {
    #[account(
        init, payer = authority, space = PrizePool::LEN,
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump
    )]
    pub prize_pool: Account<'info, PrizePool>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
    #[account(
        seeds = [b"config"], bump = config.bump,
        constraint = config.admin == authority.key() @ SolSusError::NotAdmin
    )]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, amount_lamports: u64)]
pub struct DepositPrize<'info> {
    #[account(
        mut,
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump
    )]
    pub prize_pool: Account<'info, PrizePool>,
    #[account(mut)]
    pub depositor: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, colour: String, percentage: u8)]
pub struct CreateTokenReward<'info> {
    #[account(
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump,
        has_one = authority
    )]
    pub prize_pool: Account<'info, PrizePool>,
    #[account(
        seeds = [b"agent_token", colour.as_bytes()], bump = agent_token_state.bump
    )]
    pub agent_token_state: Account<'info, AgentTokenState>,
    #[account(
        init, payer = authority, space = TokenReward::LEN,
        seeds = [b"prize_reward", prize_pool.key().as_ref(), agent_token_state.mint.as_ref()], bump
    )]
    pub token_reward: Account<'info, TokenReward>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(game_id: u64, percentages: Vec<u8>)]
pub struct DistributePrizeRewards<'info> {
    #[account(
        mut,
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump,
        has_one = authority
    )]
    pub prize_pool: Account<'info, PrizePool>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
    // remaining_accounts: AgentTokenState PDAs (mutable), in percentages order.
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct ClaimPrizeReward<'info> {
    #[account(
        mut,
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump
    )]
    pub prize_pool: Account<'info, PrizePool>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut,
        seeds = [b"prize_reward", prize_pool.key().as_ref(), mint.key().as_ref()],
        bump = token_reward.bump,
        has_one = mint
    )]
    pub token_reward: Account<'info, TokenReward>,
    #[account(
        init, payer = user, space = PrizeClaim::LEN,
        seeds = [b"prize_claim", token_reward.key().as_ref(), user.key().as_ref()], bump
    )]
    pub prize_claim: Account<'info, PrizeClaim>,
    #[account(
        associated_token::mint = mint,
        associated_token::authority = user
    )]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(mut)]
    pub user: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct ClaimPlatformFee<'info> {
    #[account(
        mut,
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump,
        has_one = platform_wallet
    )]
    pub prize_pool: Account<'info, PrizePool>,
    #[account(mut)]
    pub platform_wallet: Signer<'info>,
    pub system_program: Program<'info, System>,
}

// ─────────────────────────────────────────────────────────────
//  ENUMS
// ─────────────────────────────────────────────────────────────

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum GameStatus {
    #[default]
    Created,
    Running,
    Finished,
    /// Betting closed, waiting for the VRF callback to pick the Imposter (appended to keep indices).
    Locked,
    /// Will not finish; every stake is refunded at face value.
    Cancelled,
}

// ─────────────────────────────────────────────────────────────
//  EVENTS
// ─────────────────────────────────────────────────────────────

#[event] pub struct AdminChanged   { pub admin: Pubkey }
#[event] pub struct BettingLocked  { pub game_id: u64 }
#[event] pub struct TicketFunded   { pub game_id: u64, pub owner: Pubkey, pub amount_lamports: u64, pub balance: u64 }
#[event] pub struct TicketClaimed  { pub game_id: u64, pub owner: Pubkey, pub payout: u64, pub refund: u64 }
#[event] pub struct GameCancelled  { pub game_id: u64 }
#[event] pub struct ImposterPicked { pub game_id: u64, pub imposter_index: u8, pub imposter: String }
#[event] pub struct AgentCreated   { pub colour: String, pub authority: Pubkey }
#[event] pub struct AgentUpdated   { pub colour: String, pub won: bool }
#[event] pub struct GameCreated    { pub game_id: u64,   pub game_hash: [u8; 32] }
#[event] pub struct GameFinished   {
    pub game_id: u64, pub imposter_colour: String,
    pub winner: String, pub outcomes: Vec<bool>, pub replay_hash: [u8; 32],
}
#[event] pub struct MarketResolved { pub game_id: u64, pub market_index: u8, pub outcome: bool }
#[event] pub struct MarketCreated  { pub game_id: u64, pub market_index: u8, pub question: String }
#[event] pub struct BetPlaced      {
    pub game_id: u64, pub market_index: u8,
    pub yes: bool, pub amount_lamports: u64, pub bettor: Pubkey,
}
#[event] pub struct GameTickEvent  {
    pub game_id: u64, pub tick: u64,
    pub event_type: String, pub agent_colour: String, pub data_json: String,
}
#[event] pub struct MarketUpdated      { pub game_id: u64, pub market_index: u8, pub question: String }
#[event] pub struct MarketDeleted      { pub game_id: u64, pub market_index: u8 }
#[event] pub struct AgentTokenCreated  { pub colour: String, pub mint: Pubkey, pub authority: Pubkey }
#[event] pub struct AgentTradingStatusChanged { pub colour: String, pub enabled: bool }
#[event] pub struct AgentTokenPriceUpdated { pub colour: String, pub price_lamports_per_token: u64 }
#[event] pub struct AgentTokenStatsUpdated { pub colour: String, pub games_played: u64, pub games_won: u64, pub won: bool }
#[event] pub struct AgentTokenBought   { pub colour: String, pub buyer: Pubkey, pub token_amount: u64, pub cost_lamports: u64 }
#[event] pub struct AgentTokenSold     { pub colour: String, pub seller: Pubkey, pub token_amount: u64, pub payout_lamports: u64 }
#[event] pub struct PrizePoolCreated   { pub game_id: u64, pub authority: Pubkey, pub platform_wallet: Pubkey }
#[event] pub struct PrizeDeposited     { pub game_id: u64, pub depositor: Pubkey, pub amount_lamports: u64 }
#[event] pub struct PrizeRewardsDistributed { pub game_id: u64, pub tokens: Vec<Pubkey> }
#[event] pub struct TokenRewardCreated { pub game_id: u64, pub mint: Pubkey, pub amount: u64, pub percentage: u8 }
#[event] pub struct PrizeRewardClaimed { pub game_id: u64, pub user: Pubkey, pub mint: Pubkey, pub amount_lamports: u64 }
#[event] pub struct PlatformFeeClaimed { pub game_id: u64, pub amount_lamports: u64 }

// ─────────────────────────────────────────────────────────────
//  ERRORS
// ─────────────────────────────────────────────────────────────

#[error_code]
pub enum SolSusError {
    #[msg("Game is not Running")]          GameNotRunning,
    #[msg("Wrong game status")]            WrongStatus,
    #[msg("Caller is not the resolver")]   NotResolver,
    #[msg("Market already resolved")]      MarketAlreadyResolved,
    #[msg("Market not resolved yet")]      MarketNotResolved,
    #[msg("Amount must be > 0")]           ZeroAmount,
    #[msg("No bet on winning side")]       NoBetOnWinningSide,
    #[msg("Reward already claimed")]       AlreadyClaimed,
    #[msg("Winning pool is empty")]        EmptyPool,
    #[msg("Market already has bets")]      MarketHasBets,
    #[msg("String too long")]              QuestionTooLong,
    #[msg("Trading is locked for this token")] TradingLocked,
    #[msg("Vault SOL balance too low")]    InsufficientVaultSol,
    #[msg("Percentages must sum to 100")]  WrongPercentageSum,
    #[msg("Prize pool already distributed")] PoolAlreadyDistributed,
    #[msg("Prize pool not distributed yet")] PoolNotDistributed,
    #[msg("No agent tokens held")]         NoAgentTokens,
    #[msg("Invalid token state account")]  NotWritableTokenState,
    #[msg("Arithmetic overflow")]           Overflow,
    #[msg("Caller does not own this agent record")] NotAgentAuthority,
    #[msg("Caller is not the admin")]      NotAdmin,
    #[msg("Betting is closed for this game")] BettingClosed,
    #[msg("Imposter does not match the VRF pick")] ImposterMismatch,
    #[msg("Game has no agents")]           NoAgents,
    #[msg("Not a MagicBlock VRF oracle queue")] WrongOracleQueue,
    #[msg("Signer is not the ticket owner")] NotTicketOwner,
    #[msg("Session token is not valid for this ticket")] InvalidSession,
    #[msg("Not enough balance on the ticket")] InsufficientBalance,
    #[msg("Ticket already has the maximum number of positions")] TooManyPositions,
    #[msg("Market accounts do not match the ticket positions")] WrongMarketAccounts,
}
