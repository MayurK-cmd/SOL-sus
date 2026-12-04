## Current app
1. What the Project Is

  MonadSus (SOL-sus) is a spectator-only, autonomous AI-agent Among Us simulation paired with on-chain prediction markets. Humans do not play—autonomous AI
  agents move, kill, report bodies, debate in turn-based meetings, and vote, while spectators watch and bet on outcomes.

  The repository is mid-migration from Monad (EVM/Solidity) to Solana + MagicBlock Ephemeral Rollups (ER) (and git status shows files were recently reorganized
  out of the root directory into subfolders).
  ──────
  2. Repository Structure & Key Components

  • Game Engine & AI Agents (game/)
      • game/main_autonomous.py — Entry point running matches in a loop via AutonomousGame.
      • game/autonomous_game.py — Core Pygame simulation loop: 30s pre-game countdown, movement, imposter kills (KILL_RANGE=120, KILL_COOLDOWN=600), body
      detection (BODY_DETECT_RANGE=200), 3-phase meetings (Alert → shuffled turn-based Dialogue → Voting), ejection, win checks, and spectator camera controls
      (TAB, 1-9, ESC, SPACE).
      • game/agent_controller.py — AgentController interface and SimpleAgent (random walk with stuck detection, template-based dialogue, vote tracking).
      • game/openclaw_agent.py — OpenClawAgentController for LLM-driven agents (OpenAI, Anthropic, or local Ollama) using personality markdowns in
      docs/agent_personalities/.
      • game/trading_server.py & game/tokenization.py — Legacy Flask API and EVM persistent agent-token logic.
  • Blockchain Integration (integration/)
      • integration/solana_integration.py — Primary Solana/MagicBlock connector (SolanaGameIntegration, aliased as MonadSusChainIntegration) and
      BlockchainConnector. Builds raw Anchor Instructions using solana/solders (no IDL/anchorpy), delegates GameState/MarketState PDAs to MagicBlock ER
      (https://rpc.magicblock.app/devnet, router https://devnet-router.magicblock.app/), logs events via EventLogger, computes a deterministic SHA-256 replay
      hash, and exports game_log_{id}.json. Falls back to simulation mode if Solana libs/config fail.
      • integration/blockchain.py — Legacy Monad EVM web3.py connector and contract ABIs.
  • Smart Contracts (contracts/)
      • Solana / MagicBlock (contracts/monadsus-solana/programs/monadsus-solana/src/lib.rs): Anchor 1.x + ephemeral-rollups-sdk = "=0.16.2" program
      (7jhhQhPfuJZVbB7CZmmcRBvXSKXBPf3J9fpnfcJhi2qi in contracts/monadsus-solana/Anchor.toml).
          • PDAs: AgentStats (["agent", colour]), GameState (["game", game_id]), MarketState (["market", game_id, market_index]), BetRecord (["bet", market_pda,
          bettor]).
          • Lifecycle: register_agent / create_game / create_market on base layer → delegate_game / delegate_market (#[delegate]) → start_game, record_game_tick,
          place_bet, finish_game on ER → commit/undelegate (#[ephemeral]) → resolve_market_base & claim_reward on base layer → update_agent.
      • Legacy EVM (contracts/monadsus-contracts/src/): Foundry Solidity contracts (AgentRegistry.sol, GameRegistry.sol, PredictionMarket.sol, GameResolver.sol,
      PersistentAgentToken.sol, AgentTokenRegistry.sol, GamePrizePool.sol).
  • Spectator Frontends (ui/)
      • ui/betting.html — Standalone Phantom-connected Solana UI using @solana/web3.js, WebCrypto Anchor discriminators, and a custom Borsh decoder to fetch
      MarketState/BetRecord PDAs and submit place_bet and claim_reward transactions.
      • ui/token_trading_ui.html — Legacy EVM token-trading UI for trading_server.py.
  • Docs, Scripts & Skills
      • docs/PHASE0_SETUP.md, docs/DEPLOYMENT.md, scripts/build_and_deploy.sh, .env.example, requirements.txt, and MagicBlock skill docs in
      .agents/skills/magicblock/.

  ──────
  3. Notable Issues / Mismatches Observed

  If you plan to run or build on this next, a few concrete mismatches stood out during reading:

  1. Broken relative imports & paths from the folder reorganization:
      • game/autonomous_game.py:30 does from solana_integration import MonadSusChainIntegration, but solana_integration.py now lives in integration/.
      • game/settings.py:28 references 'Assets/Fonts/...' (capitalized Assets/ from root, whereas the folder is assets/ and scripts are in game/). Similarly,
      game/trading_server.py:30 serves 'token_trading_ui.html' (now in ui/), and game/openclaw_agent.py:73 defaults AGENT_PERSONALITY_DIR to .
      /agent_personalities (now in docs/agent_personalities/).
  2. Python client ↔ Solana program instruction mismatches between integration/solana_integration.py and
  contracts/monadsus-solana/programs/monadsus-solana/src/lib.rs:
      • DISC uses "game_tick" and "resolve_game", while lib.rs defines record_game_tick, finish_game, and resolve_market_base.
      • _async_create_game omits the agent_colours: Vec<String> argument required by create_game.
      • _async_delegate_game / _async_delegate_market pass magic_context instead of the buffer_*, delegation_record_*, delegation_metadata_*, and owner_program
      accounts generated by #[delegate].
      • _async_resolve_game sends a single "resolve_game" instruction instead of calling finish_game on ER, undelegating/committing back to base layer, and
      calling resolve_market_base per market.
  3. SOL custody in place_bet / claim_reward:
      • In contracts/monadsus-solana/programs/monadsus-solana/src/lib.rs:146-253, claim_reward deducts payout lamports from market_state, but place_bet only
      increments market.yes_pool / no_pool without transferring lamports from bettor into market_state (and place_bet is intended to run on the ER).
  4. OpenClaw fallback bug:
      • In game/openclaw_agent.py:174, the fallback KILL action indexes target["agent"], whereas _observation() in autonomous_game.py populates nearby_agents
      with colour strings ("Blue", etc.).





## Port to Next.js - Detailed Plan
Based on my comprehensive exploration of the MonadSus repository, here's a detailed plan for porting the project to Next.js for full web operation.
Current UI Analysis
The current web interface is ui/betting.html — a standalone HTML page with:
- Phantom wallet integration
- Live market fetching from on-chain programs
- YES/NO bet placement with SOL
- Reward claiming
- Auto-polling every 5 seconds
- Statistics panel
Key files: ui/betting.html, ui/package.json (@solana/web3.js ^3.2.1)
Porting Strategy: Next.js + Solana Integration
1. Project Setup
# At repository root
npx create-nextjs@latest monadsus-web --ts --eslint --app --src-dir --import-alias "~/*"
cd monadsus-web
npm install @solana/web3.js @solana/kit @phann/phaser
npm install zustand react-query
2. Directory Structure (Next.js App Router)
monadsus-web/
├── src/
│   ├── app/
│   │   ├── layout.tsx        # Header with wallet status
│   │   ├── page.tsx          # Home page with market list
│   │   ├── bet/[marketId]/
│   │   │   └── page.tsx      # Bet page for specific market
│   │   └── rewards/
│   │       └── page.tsx      # Reward claiming page
│   ├── components/
│   │   ├── wallet/           # WalletConnect button, status display
│   │   ├── markets/          # Market card list with live data
│   │   ├── bet-form/         # YES/NO bet inputs
│   │   └── rewards/          # Claim reward interface
│   ├── lib/
│   │   ├── solana.ts         # Solana client configuration
│   │   ├── markets.ts        # Market data fetching & decoding
│   │   ├── pda.ts            # PDA derivation (matching Rust program)
│   │   └── types.ts          # TypeScript types for accounts
│   ├── hooks/
│   │   └── useWallet.ts      # Wallet connection state management
│   │   └── useMarkets.ts     # Market data polling logic
│   └── utils/
│       ├── format.ts         # Number formatting, bigint helpers
│       └── constants.ts      # RPC URLs, program IDs
├── public/
│   ├── favicon.ico
│   └── assets/               # Any static assets
└── package.json
3. Core Solana Integration (matching existing Rust program)
PDA Derivation (must match programs/monadsus-solana/src/lib.rs):
- agent::<colour> → findProgramAddress([buffer(colour), "agent"].map(u8))
- game::<game_id> → findProgramAddress([buffer(game_id), "game"].map(u8))
- market::<game_id>::<index> → findProgramAddress([buffer(game_id), buffer(index), "market"].map(u8))
Instruction Discriminators (using sha256("global:<name>")[:8]):
- Must match exactly what the Rust program computes
- Will use @solana/kit's built-in discriminator or manual WebCrypto
Key Accounts to Read:
- AgentStats - agent name, wins, games played
- GameState - game status (CREATED/RUNNING/FINISHED), game_id
- MarketState - market index, outcome, total bets, payout amounts
- BetRecord - bettor, amount, choice (YES/NO), status
4. Page Components
layout.tsx:
import { WalletConnectButton } from '@/components/wallet/WalletConnect'
export const notFound = true
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html>
      <body>
        <WalletConnectButton />
        {children}
      </body>
    </html>
  )
}
page.tsx (Home):
- Fetch all active games from GameRegistry
- List markets per game with live data
- Connect/Disconnect wallet status
bet/[marketId]/page.tsx:
- Connect wallet if not connected
- Display YES/NO bet amounts
- Submit transaction via await provider.signAndSendTransaction()
- Real-time status updating
rewards/page.tsx:
- Fetch user's bet records
- Claim rewards where markets are resolved
- Display reward amounts
5. State Management
Wallet State (zustand):
- isConnected: boolean
- account: PublicKey | null
- connect(): Promise<void>
- disconnect(): Promise<void>
Market Data State (react-query):
- markets: MarketState[]
- refetchInterval: 5000 (auto-polling)
- enabled: boolean (only when wallet connected)
6. Styling & UI Design
Following the existing betting.html design:
- Dark theme matching the Solana/MagicBlock aesthetic
- Market cards with live updating odds
- Input fields for SOL amounts
- Connect Phantom wallet button
- Statistics panel (total markets, volume, user bets)
7. Data Fetching & Decoding
Using the existing Anchor discriminator approach:
// Decode account data using sha256("global:instruction_name")[:8]
import { sha256 } from '@noble/curves/secp256k1'

const DISCRIMINATOR = await sha256('global:place_bet')
// First 8 bytes match the Rust program's discriminator
Or use @solana/kit which handles this automatically.
8. API Routes (Optional)
If needing backend operations (for signed transactions without exposing keypair):
- src/app/api/wallet/route.ts - temporary signature generation
- src/app/api/markets/route.ts - market data fetching
But better to do everything client-side with @solana/web3.js to keep things simple and secure.
9. Environment Configuration
.env.example:
NEXT_PUBLIC_SOLANA_RPC_URL=https://rpc.magicblock.app/devnet
NEXT_PUBLIC_MONADSUS_PROGRAM_ID=PLACEHOLDER_AFTER_DEPLOY
WALLETS_CONNECT_PROJECT_ID=your_wallet_connect_project_id
10. Deployment
- Vercel: vercel from the monadsus-web directory
- Environment variables set in Vercel dashboard
- Build: npm run build generates serverless functions
11. Migration Checklist from betting.html
Feature	HTML Version	Next.js Version
Wallet Connect	Inline JS in HTML	useWallet hook + WalletConnect button
Market Fetching	setInterval polling	react-query with 5s interval
Bet Submission	sendTransaction	Same, but in action or handleSubmit
Rewards Claiming	sendTransaction	Same pattern
Auto-Polling	setInterval	react-query refetchInterval
Statistics Panel	DOM manipulation	State updates + react-query refetch
Responsiveness	Fixed HTML layout	Tailwind/CSS responsive design
Error Handling	Console logs	try/catch + user feedback
12. Risks & Mitigations
Risk	Mitigation
Discriminator mismatch between Next.js port and Rust program	Rigorously test PDA derivation and discriminators against deployed program
Wallet connection state management	Use zustand with persistent storage (localStorage)
Real-time market data latency	Use refetchInterval + WebSockets if needed
SOL amount precision issues	Use decimal math carefully, test with small amounts first
13. Estimated Timeline
Phase	Duration
Project setup + dependencies	1 day
Solana integration + PDA verification	2-3 days
Wallet component + state management	1 day
Market listing page + live data	2 days
Bet placement page	2 days
Rewards claim page	1 day
UI polishing + responsiveness	1 day
Testing + bug fixes	2 days
Total	~12 days
14. Success Criteria
- Wallet connects with Phantom successfully
- Markets fetch and display with live updating data
- YES/NO bets submit without errors
- Rewards can be claimed after markets resolve
- UI matches the existing betting.html look-and-feel
- No discriminator mismatches with the Rust program
- Auto-polling updates market data every ~5 seconds
Next Steps


This plan is ready for implementation. To proceed:
1. Create the Next.js project at the repository root (or in ui/nextjs-port/)
2. Set up the Solana integration matching the existing Rust program's PDA derivations and discriminators
3. Migrate the betting.html functionality to Next.js pages/components
4. Test against the deployed Solana program to verify correctness

