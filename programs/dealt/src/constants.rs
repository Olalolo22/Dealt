use anchor_lang::prelude::*;

pub const VAULT_SEED: &[u8] = b"vault";
pub const ARENA_SEED: &[u8] = b"arena";
/// Per-player sealed hand: [HAND_SEED, room_id_le, seat_index].
pub const HAND_SEED: &[u8] = b"hand";

/// Members on each sealed hand's ephemeral permission: the player's wallet and session key.
pub const HAND_PERMISSION_MEMBERS: usize = 2;

/// Seats per table. A duel is simply a table capped at 2.
pub const MIN_PLAYERS: u8 = 2;
pub const MAX_PLAYERS: usize = 6;

/// Allowed round duration bounds (seconds).
pub const MIN_DURATION_SECS: i64 = 30;
pub const MAX_DURATION_SECS: i64 = 180;

/// PnL fixed-point scale: 1_000_000 = +100.00%, 10_000 = +1.00%, 100 = +0.01%.
pub const PNL_SCALE: i128 = 1_000_000;

/// Position directions.
pub const POS_SHORT: i8 = -1;
pub const POS_FLAT: i8 = 0;
pub const POS_LONG: i8 = 1;

/// Unset winner sentinel.
pub const NO_WINNER: u8 = u8::MAX;

/// Pinned MagicBlock Devnet Private Ephemeral Rollup (Intel TDX TEE) validator, enforced
/// on-chain for the arena (`start_and_delegate`) and every sealed hand (`delegate_hand`).
/// RPC: https://devnet-tee.magicblock.app (requires an auth token).
pub const PINNED_ER_VALIDATOR: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");

/// MagicBlock Real-Time Pricing Oracle program (Pyth Lazer on the rollup).
pub const ORACLE_PROGRAM_ID: Pubkey = pubkey!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");

/// MagicBlock Pyth Lazer feeds on the devnet rollup.
pub const SOL_USD_FEED: Pubkey = pubkey!("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");
pub const BTC_USD_FEED: Pubkey = pubkey!("71wtTRDY8Gxgw56bXFt2oc6qeAbTxzStdNiC425Z51sr");
pub const ETH_USD_FEED: Pubkey = pubkey!("5vaYr1hpv8yrSpu8w3K95x22byYxUJCCNCSYJtqVWPvG");

/// Maximum acceptable oracle age (seconds) for leveraged 60-second rounds.
pub const MAX_ORACLE_AGE_SECS: i64 = 10;

/// After the buzzer, `finish_round` may close open cards at the live price for this many
/// seconds. Past it, settlement closes at `arena.last_price`, so a late caller cannot shop
/// for a better closing price.
pub const SETTLE_GRACE_SECS: i64 = 3;

/// A room that reached the rollup but never went live (stuck before the deal, waiting on the
/// randomness callback, or dealt but never started) can be aborted by anyone after this.
pub const STALE_ROOM_TIMEOUT_SECS: i64 = 180;

/// A joined room on Solana whose creator never starts it can be aborted by any seated player
/// after this, unlocking refunds.
pub const L1_LOBBY_TIMEOUT_SECS: i64 = 900;
