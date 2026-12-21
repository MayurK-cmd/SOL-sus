// Live prediction markets (base layer). The instruction builders live in ./magicblock so the
// browser, the relay and the scripts share one encoding, including session-key signing.
export { liveBetIx, liveClaimIx, liveMarketPda, livePositionPda, matchBytes as liveMatchBytes } from "./magicblock";
