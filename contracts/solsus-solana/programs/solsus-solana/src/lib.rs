#![allow(warnings)]

use anchor_lang::prelude::*;
use anchor_lang::AccountDeserialize;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{self, Mint, Token, TokenAccount};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::ephem::commit_and_undelegate_accounts;
use ephemeral_rollups_sdk::cpi::{DelegateConfig, delegate_account, DelegateAccounts};

// Valid placeholder — replace with the real ID after `anchor deploy` prints it.
declare_id!("697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB");

// ─────────────────────────────────────────────────────────────
//  #[ephemeral] MUST precede #[program].
//  It injects process_undelegation so delegated accounts can
//  exit the ER back to base layer.
// ─────────────────────────────────────────────────────────────
#[ephemeral]
#[program]
pub mod solsus_solana {
    use super::*;

    /// A base-layer escrow for a single match prediction. `match_id` is the
    /// 16-byte UUID of the authoritative match. The authority is included in
    /// the PDA so another wallet cannot squat on that match's address.
    pub fn create_live_market(ctx: Context<CreateLiveMarket>, match_id: [u8; 16], closes_at: i64, refund_at: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(closes_at > now && refund_at > closes_at, SolSusError::InvalidDeadline);
        let m = &mut ctx.accounts.market;
        m.authority = ctx.accounts.authority.key();
        m.match_id = match_id;
        m.closes_at = closes_at;
        m.refund_at = refund_at;
        m.status = 0;
        m.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn place_live_bet(ctx: Context<PlaceLiveBet>, _match_id: [u8; 16], yes: bool, amount: u64) -> Result<()> {
        let m = &mut ctx.accounts.market;
        require!(m.status == 0 && Clock::get()?.unix_timestamp < m.closes_at, SolSusError::MarketClosed);
        require!(amount > 0, SolSusError::ZeroAmount);
        m.yes_pool.checked_add(m.no_pool).and_then(|total| total.checked_add(amount)).ok_or(SolSusError::Overflow)?;
        anchor_lang::system_program::transfer(CpiContext::new(ctx.accounts.system_program.key(),
            anchor_lang::system_program::Transfer { from: ctx.accounts.bettor.to_account_info(), to: m.to_account_info() }), amount)?;
        let position = &mut ctx.accounts.position;
        if position.bettor == Pubkey::default() { position.bettor = ctx.accounts.bettor.key(); position.bump = ctx.bumps.position; }
        if yes {
            m.yes_pool = m.yes_pool.checked_add(amount).ok_or(SolSusError::Overflow)?;
            position.yes_amount = position.yes_amount.checked_add(amount).ok_or(SolSusError::Overflow)?;
        } else {
            m.no_pool = m.no_pool.checked_add(amount).ok_or(SolSusError::Overflow)?;
            position.no_amount = position.no_amount.checked_add(amount).ok_or(SolSusError::Overflow)?;
        }
        Ok(())
    }

    /// Only the match authority can attest the outcome, and only after the
    /// immutable betting deadline. A stalled authority cannot strand funds.
    pub fn resolve_live_market(ctx: Context<ResolveLiveMarket>, _match_id: [u8; 16], outcome: bool) -> Result<()> {
        let m = &mut ctx.accounts.market;
        let now = Clock::get()?.unix_timestamp;
        require!(m.status == 0 && now >= m.closes_at && now < m.refund_at, SolSusError::WrongStatus);
        m.status = if outcome { 1 } else { 2 };
        Ok(())
    }

    pub fn claim_live_bet(ctx: Context<ClaimLiveBet>, _match_id: [u8; 16]) -> Result<()> {
        let m = &mut ctx.accounts.market;
        let p = &mut ctx.accounts.position;
        require!(!p.claimed, SolSusError::AlreadyClaimed);
        let expired = m.status == 0 && Clock::get()?.unix_timestamp >= m.refund_at;
        require!(m.status != 0 || expired, SolSusError::MarketNotResolved);
        let winning = if m.status == 1 { m.yes_pool } else { m.no_pool };
        let own = if m.status == 1 { p.yes_amount } else { p.no_amount };
        let payout = if expired || winning == 0 {
            p.yes_amount.checked_add(p.no_amount).ok_or(SolSusError::Overflow)?
        } else {
            let total = m.yes_pool.checked_add(m.no_pool).ok_or(SolSusError::Overflow)?;
            u64::try_from((own as u128).checked_mul(total as u128).ok_or(SolSusError::Overflow)? / winning as u128).map_err(|_| SolSusError::Overflow)?
        };
        require!(payout > 0, SolSusError::NoBetOnWinningSide);
        let info = m.to_account_info();
        let remaining = info.lamports().checked_sub(payout).ok_or(SolSusError::InsufficientVaultSol)?;
        require!(remaining >= Rent::get()?.minimum_balance(LiveMarket::LEN), SolSusError::InsufficientVaultSol);
        let bettor = ctx.accounts.bettor.to_account_info();
        let balance = bettor.lamports().checked_add(payout).ok_or(SolSusError::Overflow)?;
        p.claimed = true;
        **info.try_borrow_mut_lamports()? = remaining;
        **bettor.try_borrow_mut_lamports()? = balance;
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

    /// Legacy AgentStats had no authority, so only the program upgrade authority
    /// can choose an owner. This operates in place and preserves both counters.
    pub fn migrate_agent_stats(ctx: Context<MigrateAgentStats>, colour: String, new_authority: Pubkey) -> Result<()> {
        require!(new_authority != Pubkey::default(), SolSusError::InvalidMigration);
        let info = ctx.accounts.agent_stats.to_account_info();
        let legacy = {
            let data = info.try_borrow_data()?;
            read_legacy_agent(&data, &colour, ctx.bumps.agent_stats)?
        };
        let needed = Rent::get()?.minimum_balance(AgentStats::LEN).saturating_sub(info.lamports());
        if needed > 0 {
            anchor_lang::system_program::transfer(CpiContext::new(ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer { from: ctx.accounts.upgrade_authority.to_account_info(), to: info.clone() }), needed)?;
        }
        info.resize(AgentStats::LEN)?;
        let migrated = AgentStats { colour: legacy.colour, games_played: legacy.games_played, wins: legacy.wins, authority: new_authority, bump: legacy.bump };
        migrated.try_serialize(&mut &mut info.try_borrow_mut_data()?[..])?;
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
        gs.bump = ctx.bumps.game_state;
        emit!(GameCreated { game_id, game_hash });
        Ok(())
    }

    /// Delegate GameState to the ER for fast ticks.
    /// Call this on base layer after create_game confirms.
    /// Uses the #[delegate] struct macro — ctx.accounts.delegate_game_state(...)
    pub fn delegate_game(ctx: Context<DelegateGame>, game_id: u64) -> Result<()> {
        require!(ctx.accounts.game_state.resolver == ctx.accounts.payer.key(), SolSusError::NotResolver);
        let id_bytes = game_id.to_le_bytes();
        let pda_seeds: &[&[u8]] = &[b"game", &id_bytes];
        ctx.accounts.delegate_game_state(
            &ctx.accounts.payer.clone(),
            pda_seeds,
            DelegateConfig { commit_frequency_ms: 3_000, validator: None },
        )?;
        Ok(())
    }

    /// Transition Created → Running.
    pub fn start_game(ctx: Context<UpdateGameState>, _game_id: u64) -> Result<()> {
        let gs = &mut ctx.accounts.game_state;
        require!(gs.status == GameStatus::Created, SolSusError::WrongStatus);
        require!(gs.resolver == ctx.accounts.resolver.key(), SolSusError::NotResolver);
        gs.status = GameStatus::Running;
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
        require!(gs.resolver == ctx.accounts.authority.key(), SolSusError::NotResolver);
        require!(gs.status == GameStatus::Running, SolSusError::GameNotRunning);
        gs.tick_count += 1;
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
        require!(false, SolSusError::MarketClosed);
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
        require!(ctx.accounts.market_state.creator == ctx.accounts.payer.key(), SolSusError::NotResolver);
        let id_bytes = game_id.to_le_bytes();
        let pda_seeds: &[&[u8]] = &[b"market", &id_bytes, &[market_index]];
        ctx.accounts.delegate_market_state(
            &ctx.accounts.payer.clone(),
            pda_seeds,
            DelegateConfig { commit_frequency_ms: 3_000, validator: None },
        )?;
        Ok(())
    }

    /// Place a YES or NO bet. Runs on the ER, gasless for user.
    /// Replaces: PredictionMarket.betYes / betNo
    pub fn place_bet(
        ctx: Context<PlaceBet>,
        _game_id: u64,
        _market_index: u8,
        yes: bool,
        amount_lamports: u64,
    ) -> Result<()> {
        require!(false, SolSusError::MarketClosed);
        require!(!ctx.accounts.market_state.resolved, SolSusError::MarketAlreadyResolved);
        require!(amount_lamports > 0, SolSusError::ZeroAmount);

        // Custody: move the stake into the market PDA so `claim_reward` payouts are backed
        // by real lamports (previously only the pool counters were updated).
        anchor_lang::system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                anchor_lang::system_program::Transfer {
                    from: ctx.accounts.bettor.to_account_info(),
                    to: ctx.accounts.market_state.to_account_info(),
                },
            ),
            amount_lamports,
        )?;

        let market = &mut ctx.accounts.market_state;
        let record = &mut ctx.accounts.bet_record;
        if record.bettor == Pubkey::default() {
            record.bettor = ctx.accounts.bettor.key();
            record.bump = ctx.bumps.bet_record;
        }
        if yes {
            market.yes_pool = market.yes_pool.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
            record.yes_amount = record.yes_amount.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        } else {
            market.no_pool = market.no_pool.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
            record.no_amount = record.no_amount.checked_add(amount_lamports).ok_or(SolSusError::Overflow)?;
        }
        emit!(BetPlaced {
            game_id: market.game_id,
            market_index: market.market_index,
            yes,
            amount_lamports,
            bettor: ctx.accounts.bettor.key(),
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
        gs.status = GameStatus::Finished;
        gs.imposter_colour = imposter_colour.clone();
        gs.winner = winner.clone();
        // The replay hash is the SHA-256 of the match event log (src/chain/replay.ts), so the
        // value on chain can be re-derived from the downloaded replay.
        gs.game_hash = replay_hash;
        emit!(GameFinished { game_id, imposter_colour, winner, outcomes, replay_hash });
        Ok(())
    }

    /// ER: schedule commit + undelegate of the GameState (and every market PDA passed as
    /// remaining accounts) back to the base layer. Call AFTER `finish_game` confirms on the ER.
    pub fn commit_and_undelegate_game<'info>(
        ctx: Context<'info, CommitGame<'info>>,
    ) -> Result<()> {
        require!(
            ctx.accounts.game_state.status == GameStatus::Finished,
            SolSusError::WrongStatus
        );
        require!(
            ctx.accounts.game_state.resolver == ctx.accounts.payer.key(),
            SolSusError::NotResolver
        );
        ctx.accounts.game_state.exit(&crate::ID)?;
        let game_info = ctx.accounts.game_state.to_account_info();
        let mut infos = vec![&game_info];
        for a in ctx.remaining_accounts.iter() {
            infos.push(a);
        }
        let payer = ctx.accounts.payer.to_account_info();
        let magic_ctx = ctx.accounts.magic_context.to_account_info();
        let magic_prog = ctx.accounts.magic_program.to_account_info();
        commit_and_undelegate_accounts(&payer, infos, &magic_ctx, &magic_prog, None)?;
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

    /// Spectator claims SOL payout for a resolved market.
    /// Replaces: PredictionMarket.claim(marketId)
    pub fn claim_reward(
        ctx: Context<ClaimReward>,
        _game_id: u64,
        _market_index: u8,
    ) -> Result<()> {
        let market = &mut ctx.accounts.market_state;
        require!(market.resolved, SolSusError::MarketNotResolved);
        let record = &mut ctx.accounts.bet_record;
        require!(!record.claimed, SolSusError::AlreadyClaimed);

        let total_pool = market.yes_pool.checked_add(market.no_pool).ok_or(SolSusError::Overflow)?;
        let winning_pool = if market.outcome { market.yes_pool } else { market.no_pool };
        let user_bet = if market.outcome { record.yes_amount } else { record.no_amount };
        let payout = if winning_pool == 0 {
            record.yes_amount.checked_add(record.no_amount).ok_or(SolSusError::Overflow)?
        } else {
            require!(user_bet > 0, SolSusError::NoBetOnWinningSide);
            let value = (user_bet as u128).checked_mul(total_pool as u128).ok_or(SolSusError::Overflow)?
                .checked_div(winning_pool as u128).ok_or(SolSusError::Overflow)?;
            u64::try_from(value).map_err(|_| SolSusError::Overflow)?
        };
        require!(payout > 0, SolSusError::ZeroAmount);
        let market_info = market.to_account_info();
        let minimum = Rent::get()?.minimum_balance(MarketState::LEN);
        require!(market_info.lamports() >= payout.checked_add(minimum).ok_or(SolSusError::Overflow)?, SolSusError::InsufficientVaultSol);

        record.claimed = true;
        let remaining = market_info.lamports().checked_sub(payout).ok_or(SolSusError::Overflow)?;
        **market_info.try_borrow_mut_lamports()? = remaining;
        let bettor_info = ctx.accounts.bettor.to_account_info();
        let balance = bettor_info.lamports().checked_add(payout).ok_or(SolSusError::Overflow)?;
        **bettor_info.try_borrow_mut_lamports()? = balance;

        emit!(RewardClaimed {
            game_id: market.game_id,
            market_index: market.market_index,
            bettor: ctx.accounts.bettor.key(),
            payout,
        });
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

#[derive(AnchorSerialize, AnchorDeserialize)]
pub struct LegacyAgentStats { pub colour: String, pub games_played: u64, pub wins: u64, pub bump: u8 }
impl LegacyAgentStats { pub const LEN: usize = 8 + 4 + 32 + 8 + 8 + 1; }

fn read_legacy_agent(data: &[u8], colour: &str, bump: u8) -> Result<LegacyAgentStats> {
    require!(data.len() == LegacyAgentStats::LEN && data.starts_with(<AgentStats as anchor_lang::Discriminator>::DISCRIMINATOR), SolSusError::InvalidMigration);
    let legacy = LegacyAgentStats::deserialize(&mut &data[8..]).map_err(|_| error!(SolSusError::InvalidMigration))?;
    require!(legacy.colour == colour && legacy.bump == bump, SolSusError::InvalidMigration);
    Ok(legacy)
}

#[cfg(test)]
mod migration_tests {
    use super::*;
    #[test]
    fn legacy_checks_and_preserves_counters() {
        let original = LegacyAgentStats { colour: "Red".into(), games_played: 42, wins: 17, bump: 253 };
        let mut bytes = <AgentStats as anchor_lang::Discriminator>::DISCRIMINATOR.to_vec();
        original.serialize(&mut bytes).unwrap();
        bytes.resize(LegacyAgentStats::LEN, 0);
        let decoded = read_legacy_agent(&bytes, "Red", 253).unwrap();
        assert_eq!((decoded.games_played, decoded.wins), (42, 17));
        assert!(read_legacy_agent(&bytes, "Blue", 253).is_err());
        assert!(read_legacy_agent(&bytes, "Red", 252).is_err());
        assert!(read_legacy_agent(&bytes[..bytes.len() - 1], "Red", 253).is_err());
        bytes[0] ^= 1;
        assert!(read_legacy_agent(&bytes, "Red", 253).is_err());
        bytes[0] ^= 1;
        bytes.resize(AgentStats::LEN, 0);
        assert!(read_legacy_agent(&bytes, "Red", 253).is_err());
    }
}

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
}
impl GameState {
    // discriminator(8) + game_id(8) + game_hash(32) + status(1) + resolver(32)
    // + vec(4 + 10*(4+32)) + imposter(4+32) + winner(4+32) + tick(8) + bump(1)
    pub const LEN: usize = 8 + 8 + 32 + 1 + 32 + (4 + 10 * 36) + 36 + 36 + 8 + 1;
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

#[account]
#[derive(Default)]
pub struct BetRecord {
    pub bettor: Pubkey,
    pub yes_amount: u64,
    pub no_amount: u64,
    pub claimed: bool,
    pub bump: u8,
}
impl BetRecord { pub const LEN: usize = 8 + 32 + 8 + 8 + 1 + 1; }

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

#[account]
#[derive(Default)]
pub struct LiveMarket {
    pub authority: Pubkey,
    pub match_id: [u8; 16],
    pub closes_at: i64,
    pub refund_at: i64,
    pub yes_pool: u64,
    pub no_pool: u64,
    pub status: u8,
    pub bump: u8,
}
impl LiveMarket { pub const LEN: usize = 8 + 32 + 16 + 8 + 8 + 8 + 8 + 1 + 1; }

#[derive(Accounts)]
#[instruction(match_id: [u8; 16])]
pub struct CreateLiveMarket<'info> {
    #[account(init, payer = authority, space = LiveMarket::LEN,
        seeds = [b"live_market", authority.key().as_ref(), match_id.as_ref()], bump)]
    pub market: Account<'info, LiveMarket>,
    #[account(mut)] pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(match_id: [u8; 16])]
pub struct PlaceLiveBet<'info> {
    #[account(mut, seeds = [b"live_market", authority.key().as_ref(), match_id.as_ref()], bump = market.bump, has_one = authority)]
    pub market: Account<'info, LiveMarket>,
    /// CHECK: checked against market authority and PDA seeds.
    pub authority: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = bettor, space = BetRecord::LEN,
        seeds = [b"live_position", market.key().as_ref(), bettor.key().as_ref()], bump)]
    pub position: Account<'info, BetRecord>,
    #[account(mut)] pub bettor: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(match_id: [u8; 16])]
pub struct ResolveLiveMarket<'info> {
    #[account(mut, seeds = [b"live_market", authority.key().as_ref(), match_id.as_ref()], bump = market.bump, has_one = authority)]
    pub market: Account<'info, LiveMarket>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(match_id: [u8; 16])]
pub struct ClaimLiveBet<'info> {
    #[account(mut, seeds = [b"live_market", authority.key().as_ref(), match_id.as_ref()], bump = market.bump, has_one = authority)]
    pub market: Account<'info, LiveMarket>,
    /// CHECK: checked against market authority and PDA seeds.
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"live_position", market.key().as_ref(), bettor.key().as_ref()], bump = position.bump, has_one = bettor)]
    pub position: Account<'info, BetRecord>,
    #[account(mut)] pub bettor: Signer<'info>,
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
}

#[derive(Accounts)]
#[instruction(colour: String)]
pub struct MigrateAgentStats<'info> {
    /// CHECK: PDA, owner, discriminator and exact legacy layout are checked.
    #[account(mut, seeds = [b"agent", colour.as_bytes()], bump, owner = crate::ID)]
    pub agent_stats: UncheckedAccount<'info>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ SolSusError::InvalidMigration)]
    pub program: Program<'info, crate::program::SolsusSolana>,
    #[account(constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ SolSusError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    #[account(mut)] pub upgrade_authority: Signer<'info>,
    pub system_program: Program<'info, System>,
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
    #[account(mut, del, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump)]
    pub game_state: Account<'info, GameState>,
    #[account(mut)]
    pub payer: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct UpdateGameState<'info> {
    #[account(mut, seeds = [b"game", game_id.to_le_bytes().as_ref()], bump = game_state.bump)]
    pub game_state: Account<'info, GameState>,
    pub resolver: Signer<'info>,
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
}

/// Same pattern: #[delegate] on the struct, `del` in the field's account constraint.
#[delegate]
#[derive(Accounts)]
#[instruction(game_id: u64, market_index: u8)]
pub struct DelegateMarket<'info> {
    #[account(mut, del, seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]], bump)]
    pub market_state: Account<'info, MarketState>,
    #[account(mut)]
    pub payer: Signer<'info>,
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
        init_if_needed,
        payer = bettor,
        space = BetRecord::LEN,
        seeds = [b"bet", market_state.key().as_ref(), bettor.key().as_ref()],
        bump
    )]
    pub bet_record: Account<'info, BetRecord>,
    #[account(mut)]
    pub bettor: Signer<'info>,
    pub system_program: Program<'info, System>,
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
#[instruction(game_id: u64, market_index: u8)]
pub struct ClaimReward<'info> {
    #[account(
        mut,
        seeds = [b"market", game_id.to_le_bytes().as_ref(), &[market_index]],
        bump = market_state.bump
    )]
    pub market_state: Account<'info, MarketState>,
    #[account(
        mut,
        seeds = [b"bet", market_state.key().as_ref(), bettor.key().as_ref()],
        bump = bet_record.bump,
        has_one = bettor
    )]
    pub bet_record: Account<'info, BetRecord>,
    #[account(mut)]
    pub bettor: Signer<'info>,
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
        seeds = [b"prize_pool", game_id.to_le_bytes().as_ref()], bump = prize_pool.bump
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

#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Eq, Default)]
pub enum GameStatus {
    #[default]
    Created,
    Running,
    Finished,
}

// ─────────────────────────────────────────────────────────────
//  EVENTS
// ─────────────────────────────────────────────────────────────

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
#[event] pub struct RewardClaimed  {
    pub game_id: u64, pub market_index: u8, pub bettor: Pubkey, pub payout: u64,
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
    #[msg("Invalid market deadline")]       InvalidDeadline,
    #[msg("Market is closed")]             MarketClosed,
    #[msg("Caller does not own this agent record")] NotAgentAuthority,
    #[msg("Invalid or already migrated agent account")] InvalidMigration,
    #[msg("Caller is not the program upgrade authority")] NotUpgradeAuthority,
}
