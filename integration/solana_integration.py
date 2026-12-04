"""
Solana Integration Module for MonadSus.

Replaces blockchain.py (Monad EVM / web3.py).
Uses raw TransactionInstruction with Anchor discriminators -- no IDL required.

Architecture:
  Base layer  → init PDAs, delegate to ER, final settle + claim
  Ephemeral Rollup → game ticks, bets (fast, gasless)
"""

import asyncio
import hashlib
import json
import os
import struct
import time
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Optional

# ---------------------------------------------------------------------------
# Solana imports — graceful fallback if not installed
# ---------------------------------------------------------------------------
try:
    from solana.rpc.async_api import AsyncClient
    from solana.rpc.commitment import Confirmed
    from solders.keypair import Keypair
    from solders.pubkey import Pubkey
    from solders.system_program import ID as SYSTEM_PROGRAM_ID
    from solders.instruction import AccountMeta, Instruction
    from solders.transaction import Transaction as SoldersTransaction
    import base58

    SOLANA_AVAILABLE = True
except ImportError:
    SOLANA_AVAILABLE = False
    AsyncClient = None  # type: ignore

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

BASE_RPC     = os.environ.get("SOLANA_RPC_URL",        "https://rpc.magicblock.app/devnet")
ROUTER_RPC   = os.environ.get("MAGICBLOCK_ROUTER_URL", "https://devnet-router.magicblock.app/")
PROGRAM_ID   = os.environ.get("MONADSUS_PROGRAM_ID",   "7jhhQhPfuJZVbB7CZmmcRBvXSKXBPf3J9fpnfcJhi2qi")
KEYPAIR_PATH = os.environ.get("SOLANA_KEYPAIR_PATH",   str(Path.home() / ".config" / "solana" / "id.json"))
LIVE_MODE    = os.environ.get("SOLANA_LIVE_MODE",      "1") == "1"

DELEGATION_PROGRAM_ID = "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh"


# ---------------------------------------------------------------------------
# Anchor discriminator helper
# SHA-256("global:<ix_name>")[:8]
# ---------------------------------------------------------------------------

def _disc(name: str) -> bytes:
    return hashlib.sha256(f"global:{name}".encode()).digest()[:8]


DISC = {
    "register_agent":  _disc("register_agent"),
    "update_agent":    _disc("update_agent"),
    "create_game":     _disc("create_game"),
    "start_game":      _disc("start_game"),
    "delegate_game":   _disc("delegate_game"),
    "delegate_market": _disc("delegate_market"),
    "game_tick":       _disc("game_tick"),
    "create_market":   _disc("create_market"),
    "resolve_game":    _disc("resolve_game"),
    "finish_game":     _disc("finish_game"),
    "place_bet":       _disc("place_bet"),
    "claim_reward":    _disc("claim_reward"),
}


# ---------------------------------------------------------------------------
# Enums
# ---------------------------------------------------------------------------

class GameStatus(Enum):
    CREATED  = "Created"
    RUNNING  = "Running"
    FINISHED = "Finished"


class MarketType(Enum):
    CREW_WINS         = "CREW_WINS"
    AGENT_IS_IMPOSTER = "AGENT_{}_IS_IMPOSTER"
    AGENT_SURVIVES    = "AGENT_{}_SURVIVES"


# ---------------------------------------------------------------------------
# Event Logger  (unchanged — same SHA-256 hash logic as original)
# ---------------------------------------------------------------------------

@dataclass
class GameEvent:
    timestamp: float
    event_type: str
    agent_id: Optional[str]
    data: dict = field(default_factory=dict)

    def to_dict(self):
        return {
            "t": self.timestamp,
            "type": self.event_type,
            "agent_id": self.agent_id,
            "data": self.data,
        }

    def to_json(self):
        return json.dumps(self.to_dict(), sort_keys=True)


class EventLogger:
    def __init__(self):
        self.events: list[GameEvent] = []
        self.game_start_time: float = 0.0

    def start_game(self):
        self.game_start_time = time.time()
        self.events = []
        self.log("GAME_START", None, {})

    def log(self, event_type: str, agent_id: Optional[str], data: dict) -> GameEvent:
        t = time.time() - self.game_start_time if self.game_start_time else 0.0
        event = GameEvent(timestamp=t, event_type=event_type, agent_id=agent_id, data=data)
        self.events.append(event)
        return event

    def log_kill(self, killer: str, victim: str):
        return self.log("KILL", killer, {"victim": victim})

    def log_meeting(self, caller: str):
        return self.log("MEETING_START", caller, {})

    def log_speak(self, agent: str, message: str):
        return self.log("SPEAK", agent, {"message": message})

    def log_vote(self, voter: str, target: Optional[str]):
        return self.log("VOTE", voter, {"target": target})

    def log_eject(self, agent: str, was_imposter: bool):
        return self.log("EJECT", agent, {"was_imposter": was_imposter})

    def log_game_end(self, winner: str, imposter: str):
        return self.log("GAME_END", None, {"winner": winner, "imposter": imposter})

    def compute_hash(self) -> str:
        event_data = [e.to_json() for e in self.events]
        combined = "|".join(event_data)
        return hashlib.sha256(combined.encode()).hexdigest()

    def export_json(self) -> str:
        return json.dumps([e.to_dict() for e in self.events], indent=2)


# ---------------------------------------------------------------------------
# PDA helpers
# ---------------------------------------------------------------------------

def find_agent_pda(colour: str, program_id: "Pubkey") -> "tuple[Pubkey, int]":
    return Pubkey.find_program_address([b"agent", colour.encode()], program_id)


def find_game_pda(game_id: int, program_id: "Pubkey") -> "tuple[Pubkey, int]":
    return Pubkey.find_program_address([b"game", game_id.to_bytes(8, "little")], program_id)


def find_market_pda(game_id: int, market_index: int, program_id: "Pubkey") -> "tuple[Pubkey, int]":
    return Pubkey.find_program_address(
        [b"market", game_id.to_bytes(8, "little"), bytes([market_index])],
        program_id,
    )


def find_bet_pda(market_pda: "Pubkey", bettor: "Pubkey", program_id: "Pubkey") -> "tuple[Pubkey, int]":
    return Pubkey.find_program_address(
        [b"bet", bytes(market_pda), bytes(bettor)],
        program_id,
    )


# ---------------------------------------------------------------------------
# Low-level transaction sender
# ---------------------------------------------------------------------------

def _encode_string(s: str) -> bytes:
    b = s.encode("utf-8")
    return struct.pack("<I", len(b)) + b


def _encode_u64(v: int) -> bytes:
    return struct.pack("<Q", v)


def _encode_u8(v: int) -> bytes:
    return struct.pack("<B", v)


def _encode_bool(v: bool) -> bytes:
    return bytes([1 if v else 0])


async def _send_ix(
    client: "AsyncClient",
    keypair: "Keypair",
    ix: "Instruction",
) -> str:
    """Send a single instruction as a transaction. Returns signature."""
    bh_resp = await client.get_latest_blockhash()
    blockhash = bh_resp.value.blockhash

    tx = SoldersTransaction.new_signed_with_payer(
        [ix],
        keypair.pubkey(),
        [keypair],
        blockhash,
    )
    resp = await client.send_transaction(tx)
    sig = str(resp.value)
    print(f"    tx: {sig}")
    return sig


# ---------------------------------------------------------------------------
# BlockchainConnector  (raw-tx version — no anchorpy/IDL)
# ---------------------------------------------------------------------------

class BlockchainConnector:
    """
    Sends Anchor instructions as raw transactions.
    Same public API as the previous anchorpy-based version.
    """

    def __init__(self, live_mode: bool = LIVE_MODE):
        self.live_mode = live_mode
        self._keypair: Optional["Keypair"] = None
        self._program_id: Optional["Pubkey"] = None
        self._er_fqdn: Optional[str] = None

        self.agent_name_to_id: dict[str, int] = {}
        self._local_market_count: int = 0
        self._local_game_count: int = 0

        if self.live_mode:
            if not SOLANA_AVAILABLE:
                print("  [CHAIN] ⚠ solana/solders not installed. Falling back to simulation.")
                self.live_mode = False
            else:
                try:
                    self._init_sync()
                except Exception as e:
                    print(f"  [CHAIN] ⚠ Solana init failed: {e}. Falling back to simulation.")
                    self.live_mode = False

    def _load_keypair(self) -> "Keypair":
        path = Path(KEYPAIR_PATH).expanduser()
        with open(path) as f:
            secret = json.load(f)
        return Keypair.from_bytes(bytes(secret))

    def _init_sync(self):
        self._keypair = self._load_keypair()
        self._program_id = Pubkey.from_string(PROGRAM_ID)
        print(f"  [CHAIN] Keypair loaded: {self._keypair.pubkey()}")
        print(f"  [CHAIN] Program ID: {self._program_id}")

    def _client(self, rpc_url: str = None) -> "AsyncClient":
        return AsyncClient(rpc_url or BASE_RPC, commitment=Confirmed)

    def _run(self, coro):
        """Run an async coroutine from sync code."""
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                # Already in async context — use a thread executor
                import concurrent.futures
                with concurrent.futures.ThreadPoolExecutor() as pool:
                    future = pool.submit(asyncio.run, coro)
                    return future.result()
            return loop.run_until_complete(coro)
        except RuntimeError:
            return asyncio.run(coro)

    def _resolve_er_endpoint_sync(self, game_pda: "Pubkey") -> str:
        import urllib.request
        url = f"{ROUTER_RPC}delegation_status?account={game_pda}"
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:
                data = json.loads(resp.read())
                return data.get("fqdn", BASE_RPC)
        except Exception:
            return BASE_RPC

    # ── Agent Registry ──────────────────────────────────────────────────────

    def register_agent(self, agent_id: str, name: str) -> int:
        next_id = len(self.agent_name_to_id) + 1
        self.agent_name_to_id[agent_id] = next_id
        if self.live_mode:
            try:
                self._run(self._async_register_agent(name))
            except Exception as e:
                print(f"  [CHAIN] register_agent error (continuing): {e}")
        else:
            print(f"  [CHAIN] Agent registered (sim): {name} id={next_id}")
        return next_id

    async def _async_register_agent(self, colour: str):
        pda, _bump = find_agent_pda(colour, self._program_id)
        data = DISC["register_agent"] + _encode_string(colour)
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)
        print(f"  [CHAIN] Agent PDA created: {colour} → {pda}")

    def update_agent_stats(self, agent_id: str, won: bool):
        if self.live_mode:
            try:
                self._run(self._async_update_agent(agent_id, won))
            except Exception as e:
                print(f"  [CHAIN] update_agent error (continuing): {e}")
        print(f"  [CHAIN] Agent stats updated: {agent_id} won={won}")

    async def _async_update_agent(self, colour: str, won: bool):
        pda, _ = find_agent_pda(colour, self._program_id)
        data = DISC["update_agent"] + _encode_string(colour) + _encode_bool(won)
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)

    # ── Game Registry ───────────────────────────────────────────────────────

    def create_game(self, game_hash: str) -> int:
        self._local_game_count += 1
        game_id = self._local_game_count
        if self.live_mode:
            hash_bytes = bytes.fromhex(game_hash[:64].ljust(64, "0"))[:32]
            try:
                self._run(self._async_create_game(game_id, hash_bytes))
            except Exception as e:
                print(f"  [CHAIN] create_game error (continuing): {e}")
        else:
            print(f"  [CHAIN] Game created (sim): id={game_id}")
        return game_id

    async def _async_create_game(self, game_id: int, game_hash: bytes):
        pda, _ = find_game_pda(game_id, self._program_id)
        hash32 = (game_hash + b"\x00" * 32)[:32]
        # u64 game_id + [u8;32] hash
        data = DISC["create_game"] + _encode_u64(game_id) + hash32
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)
        print(f"  [CHAIN] GameState PDA created: id={game_id} → {pda}")

    def start_game(self, game_id: int):
        if self.live_mode:
            try:
                self._run(self._async_start_game(game_id))
            except Exception as e:
                print(f"  [CHAIN] start_game error (continuing): {e}")
        print(f"  [CHAIN] Game started: id={game_id}")

    async def _async_start_game(self, game_id: int):
        pda, _ = find_game_pda(game_id, self._program_id)
        data = DISC["start_game"] + _encode_u64(game_id)
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)

    def finish_game(self, game_id: int):
        print(f"  [CHAIN] finish_game — handled via resolve_game")

    # ── Delegation to ER ────────────────────────────────────────────────────

    def delegate_game_to_er(self, game_id: int) -> str:
        if self.live_mode:
            try:
                er_fqdn = self._run(self._async_delegate_game(game_id))
                self._er_fqdn = er_fqdn
                return er_fqdn
            except Exception as e:
                print(f"  [CHAIN] delegate_game error (continuing): {e}")
        self._er_fqdn = BASE_RPC
        print(f"  [CHAIN] Game delegation skipped (sim)")
        return BASE_RPC

    async def _async_delegate_game(self, game_id: int) -> str:
        pda, _ = find_game_pda(game_id, self._program_id)
        magic_ctx, _ = Pubkey.find_program_address(
            [b"magic_context"], Pubkey.from_string(DELEGATION_PROGRAM_ID)
        )
        data = DISC["delegate_game"] + _encode_u64(game_id)
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=magic_ctx, is_signer=False, is_writable=True),
                AccountMeta(pubkey=Pubkey.from_string(DELEGATION_PROGRAM_ID), is_signer=False, is_writable=False),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)
        print(f"  [CHAIN] GameState delegated to ER: {pda}")
        return self._resolve_er_endpoint_sync(pda)

    def delegate_market_to_er(self, game_id: int, market_index: int):
        if self.live_mode:
            try:
                self._run(self._async_delegate_market(game_id, market_index))
            except Exception as e:
                print(f"  [CHAIN] delegate_market error (continuing): {e}")

    async def _async_delegate_market(self, game_id: int, market_index: int):
        pda, _ = find_market_pda(game_id, market_index, self._program_id)
        magic_ctx, _ = Pubkey.find_program_address(
            [b"magic_context"], Pubkey.from_string(DELEGATION_PROGRAM_ID)
        )
        data = DISC["delegate_market"] + _encode_u64(game_id) + _encode_u8(market_index)
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=magic_ctx, is_signer=False, is_writable=True),
                AccountMeta(pubkey=Pubkey.from_string(DELEGATION_PROGRAM_ID), is_signer=False, is_writable=False),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)
        print(f"  [CHAIN] MarketState delegated: idx={market_index} → {pda}")

    # ── Game Tick (ER) ──────────────────────────────────────────────────────

    def send_game_tick(self, game_id: int, event_type: str, agent_colour: str, data: dict):
        if self.live_mode:
            try:
                self._run(self._async_game_tick(game_id, event_type, agent_colour, data))
            except Exception as e:
                print(f"  [CHAIN] game_tick error (continuing): {e}")

    async def _async_game_tick(self, game_id: int, event_type: str, agent_colour: str, data: dict):
        er_rpc = self._er_fqdn or BASE_RPC
        pda, _ = find_game_pda(game_id, self._program_id)
        payload = json.dumps(data)
        ix_data = (
            DISC["game_tick"]
            + _encode_u64(game_id)
            + _encode_string(event_type)
            + _encode_string(agent_colour)
            + _encode_string(payload)
        )
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=False),
            ],
            data=bytes(ix_data),
        )
        async with self._client(er_rpc) as client:
            await _send_ix(client, self._keypair, ix)

    # ── Prediction Markets ──────────────────────────────────────────────────

    def create_market(self, game_id: int, question: str) -> int:
        self._local_market_count += 1
        market_index = self._local_market_count
        if self.live_mode:
            try:
                self._run(self._async_create_market(game_id, market_index, question))
            except Exception as e:
                print(f"  [CHAIN] create_market error (continuing): {e}")
        else:
            print(f"  [CHAIN] Market created (sim): idx={market_index} '{question}'")
        return market_index

    async def _async_create_market(self, game_id: int, market_index: int, question: str):
        pda, _ = find_market_pda(game_id, market_index, self._program_id)
        ix_data = (
            DISC["create_market"]
            + _encode_u64(game_id)
            + _encode_u8(market_index)
            + _encode_string(question)
        )
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(ix_data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)
        print(f"  [CHAIN] MarketState PDA created: idx={market_index} → {pda}")

    def resolve_market(self, market_id: int, outcome: bool):
        """Handled in bulk via resolve_game."""
        print(f"  [CHAIN] resolve_market({market_id}, {outcome}) — batched in resolve_game")

    def resolve_game(self, game_id: int, market_outcomes: dict):
        if self.live_mode:
            try:
                self._run(self._async_resolve_game(game_id, market_outcomes))
            except Exception as e:
                print(f"  [CHAIN] resolve_game error (continuing): {e}")
        print(f"  [CHAIN] Game resolved: id={game_id}")

    async def _async_resolve_game(self, game_id: int, market_outcomes: dict):
        pda, _ = find_game_pda(game_id, self._program_id)
        # Encode outcomes as vec of (u8, bool) pairs
        outcomes_bytes = struct.pack("<I", len(market_outcomes))
        for idx, outcome in market_outcomes.items():
            outcomes_bytes += _encode_u8(int(idx)) + _encode_bool(outcome)
        ix_data = DISC["resolve_game"] + _encode_u64(game_id) + outcomes_bytes
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=False),
            ],
            data=bytes(ix_data),
        )
        async with self._client() as client:
            await _send_ix(client, self._keypair, ix)

    def place_bet(self, game_id: int, market_index: int, side: bool, amount_lamports: int) -> str:
        if self.live_mode:
            try:
                return self._run(self._async_place_bet(game_id, market_index, side, amount_lamports))
            except Exception as e:
                print(f"  [CHAIN] place_bet error: {e}")
                return ""
        print(f"  [CHAIN] Bet placed (sim): market={market_index} side={side}")
        return "sim_sig"

    async def _async_place_bet(self, game_id: int, market_index: int, side: bool, amount_lamports: int) -> str:
        market_pda, _ = find_market_pda(game_id, market_index, self._program_id)
        bet_pda, _ = find_bet_pda(market_pda, self._keypair.pubkey(), self._program_id)
        er_rpc = self._er_fqdn or BASE_RPC
        ix_data = (
            DISC["place_bet"]
            + _encode_u64(game_id)
            + _encode_u8(market_index)
            + _encode_bool(side)
            + _encode_u64(amount_lamports)
        )
        ix = Instruction(
            program_id=self._program_id,
            accounts=[
                AccountMeta(pubkey=market_pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=bet_pda, is_signer=False, is_writable=True),
                AccountMeta(pubkey=self._keypair.pubkey(), is_signer=True, is_writable=True),
                AccountMeta(pubkey=SYSTEM_PROGRAM_ID, is_signer=False, is_writable=False),
            ],
            data=bytes(ix_data),
        )
        async with self._client(er_rpc) as client:
            return await _send_ix(client, self._keypair, ix)


# ---------------------------------------------------------------------------
# SolanaGameIntegration  (high-level, called by autonomous_game.py)
# ---------------------------------------------------------------------------

class SolanaGameIntegration:
    """
    High-level integration layer. Called by AutonomousGame.
    Identical public API to original MonadSusChainIntegration.
    """

    def __init__(self, live_mode: bool = LIVE_MODE):
        self.connector = BlockchainConnector(live_mode=live_mode)
        self.logger    = EventLogger()
        self.game_id: Optional[int] = None
        self.markets: dict[str, int] = {}
        self.agent_colours: list[str] = []
        self.imposter_colour: str = ""

    def on_game_start(self, agent_colours: list[str], imposter_colour: str) -> int:
        self.agent_colours   = agent_colours
        self.imposter_colour = imposter_colour
        self.markets         = {}

        self.logger.start_game()

        for colour in agent_colours:
            if colour not in self.connector.agent_name_to_id:
                self.connector.register_agent(colour, colour)

        initial_hash = hashlib.sha256(f"MONADSUS_{time.time()}".encode()).hexdigest()
        self.game_id = self.connector.create_game(initial_hash)

        self._create_markets()

        er_fqdn = self.connector.delegate_game_to_er(self.game_id)
        for market_index in self.markets.values():
            self.connector.delegate_market_to_er(self.game_id, market_index)

        self.connector.start_game(self.game_id)

        print(f"  [CHAIN] Game {self.game_id} running. ER: {er_fqdn}")
        return self.game_id

    def _create_markets(self):
        assert self.game_id is not None
        self.markets["CREW_WINS"] = self.connector.create_market(
            self.game_id, "Will the Crew win?"
        )
        for colour in self.agent_colours:
            self.markets[f"{colour}_IS_IMPOSTER"] = self.connector.create_market(
                self.game_id, f"Is {colour} the Imposter?"
            )
            self.markets[f"{colour}_SURVIVES"] = self.connector.create_market(
                self.game_id, f"Will {colour} survive?"
            )

    def on_game_tick(self, event_type: str, agent_colour: str, data: dict):
        self.connector.send_game_tick(self.game_id, event_type, agent_colour, data)

    def on_game_end(self, winner: str, imposter_colour: str, alive_agents: list[str]):
        assert self.game_id is not None
        self.logger.log_game_end(winner, imposter_colour)
        final_hash = self.logger.compute_hash()
        print(f"\n  [CHAIN] Final game hash: {final_hash}")

        crew_won = winner == "CREW"
        market_outcomes: dict[int, bool] = {}

        crew_wins_idx = self.markets.get("CREW_WINS")
        if crew_wins_idx:
            market_outcomes[crew_wins_idx] = crew_won

        for colour in self.agent_colours:
            is_imp_idx = self.markets.get(f"{colour}_IS_IMPOSTER")
            if is_imp_idx:
                market_outcomes[is_imp_idx] = (colour == imposter_colour)
            surv_idx = self.markets.get(f"{colour}_SURVIVES")
            if surv_idx:
                market_outcomes[surv_idx] = (colour in alive_agents)

        self.connector.resolve_game(self.game_id, market_outcomes)

        for colour in self.agent_colours:
            is_winner = (crew_won and colour != imposter_colour) or \
                        (not crew_won and colour == imposter_colour)
            self.connector.update_agent_stats(colour, is_winner)

        log_path = f"game_log_{self.game_id}.json"
        with open(log_path, "w") as f:
            f.write(self.logger.export_json())
        print(f"  [CHAIN] Event log saved: {log_path}")

    def on_pre_game_trading_start(self):
        print(f"  [CHAIN] Pre-game trading open (game {self.game_id})")

    def on_game_actually_start(self):
        print(f"  [CHAIN] Game {self.game_id} ticking on ER")


# ---------------------------------------------------------------------------
# Backwards-compatibility shim
# ---------------------------------------------------------------------------
MonadSusChainIntegration = SolanaGameIntegration
BlockchainConnector = BlockchainConnector
