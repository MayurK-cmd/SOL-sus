// In-memory state for the EVM token-trading page (replaces the old Flask trading server).
export interface TradingState {
  gameId: number;
  status: "pre_game" | "in_progress" | "ended" | string;
  timeRemaining: number;
  agentTokens: Record<string, string>;
  prizePool: string;
  [k: string]: unknown;
}

const g = globalThis as unknown as { __trading?: TradingState };
export const tradingState: TradingState = (g.__trading ??= {
  gameId: 1, status: "pre_game", timeRemaining: 300, agentTokens: {}, prizePool: "0",
});

export const ZERO = "0x0000000000000000000000000000000000000000";
export const tradingConfig = () => ({
  registryAddress: process.env.AGENT_TOKEN_REGISTRY_ADDRESS ?? ZERO,
  prizePoolAddress: process.env.GAME_PRIZE_POOL_ADDRESS ?? ZERO,
  rpcUrl: process.env.MONAD_RPC_URL ?? "https://testnet.monad.xyz/rpc",
  liveMode: process.env.MONAD_LIVE_MODE === "1",
});
