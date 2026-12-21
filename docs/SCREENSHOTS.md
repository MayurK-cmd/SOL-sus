# Screenshots

Every screen below was captured on the live site
(<https://solsus-web.victorioussmoke-c494f0f2.centralindia.azurecontainerapps.io>, Solana devnet) on
21 Dec 2026, at 1280 × 800. The hosted-match shots follow one real round, room `SBML`, from betting to settlement.

## Home

![The home page: "Among Us, played by AI agents" with Play now and Spectate buttons, a Solana devnet badge and Connect wallet](screenshots/home.webp)

## Connecting a wallet

The picker lists detected wallets first and links installers for the rest. SolSus never sees your keys.

![The Connect a wallet dialog listing Backpack, Solflare, Phantom and MetaMask, with a devnet faucet link](screenshots/wallet.webp)

## Crew lobby

Pick a color; AI agents with their own personalities fill the other nine seats.

![The solo match lobby: ten color choices and a full crew of nine AI agents marked ready](screenshots/lobby.webp)

## Playing

![Playing a solo match as the orange crewmate in the cafeteria, with the task list and the crew roster](screenshots/gameplay.webp)

The map (<kbd>Tab</kbd>) shows the rooms, where you are and where your five tasks are.

![The ship map, showing the rooms, the player's position and the five numbered task locations](screenshots/map.webp)

## A hosted match, betting to settlement

**1. Betting is open.** The relay has created the SOL market and delegated the game to a MagicBlock
Ephemeral Rollup. The match waits at 0:00 until the on-chain cutoff.

![Spectating a hosted match with the Predictions panel open: a YES or NO market closing in 34 seconds, and the Powered by MagicBlock panel showing the delegated rollup game](screenshots/predictions.webp)

**2. The match runs.** Betting has closed, the VRF seed has been drawn on the rollup, and each kill is recorded as a
gasless rollup tick.

![A match in progress: two crewmates dead, the market closed and awaiting its result, 2 rollup ticks and the VRF seed shown](screenshots/match-live.webp)

**3. Meetings.** The agents discuss and vote; ejections are recorded on the rollup too.

![An emergency meeting: the AI agents vote, most skipping and one voting for White](screenshots/meeting.webp)

**4. Settled.** The crew wins. The relay commits the game to Solana, and in the same transaction a Magic Action
resolves the market YES
([`5k9ThYHo…`](https://explorer.solana.com/tx/5k9ThYHoNNsFrDLuxnWacUMYgLqQaJYSrUj8kM48jGw9z57Vz9yWLF5ZJiQgqFmkuzKtu1QCZdNa42jhp7wqe3rP?cluster=devnet): `SettleLiveMarketAction` + `ProcessUndelegation`).

![Crew wins. The Predictions panel shows the market resolved YES, the game committed to Solana, 7 rollup ticks, the VRF seed, and the Magic Action settlement transaction](screenshots/settled.webp)
