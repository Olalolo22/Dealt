use anchor_lang::prelude::*;

use ephemeral_rollups_sdk::access_control::structs::EphemeralPermission;

use crate::cards::HAND_SIZE;
use crate::constants::{HAND_PERMISSION_MEMBERS, MAX_PLAYERS};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ArenaStatus {
    /// Waiting for players (on Solana), or delegated and waiting for the deal.
    Lobby,
    /// Hands are sealed and the randomness request is out.
    Dealing,
    /// Every hand is dealt. Players can look at their own cards before the clock starts.
    Dealt,
    /// The clock is running.
    Live,
    Finished,
    Aborted,
}

impl Default for ArenaStatus {
    fn default() -> Self {
        ArenaStatus::Lobby
    }
}

/// Holds the pot on Solana. Never delegated: the money never leaves Solana.
#[account]
pub struct Vault {
    pub room_id: u64,
    pub creator: Pubkey,
    pub entry_fee: u64,
    pub total_pot: u64,
    pub claimed: bool,
    pub cancelled: bool,
    /// Bitmask of seats that have already claimed their payout, tie split or refund.
    pub claimed_mask: u8,
    pub bump: u8,
}

impl Vault {
    pub const SPACE: usize = 8 + 8 + 32 + 8 + 8 + 1 + 1 + 1 + 1;
}

/// A seat on the public scoreboard. During the round it only shows the score banked from
/// cards already closed and how many cards were played. The hand itself is filled in at the
/// buzzer, when everything is revealed.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct PlayerSeat {
    /// Player's main wallet (receives the payout).
    pub wallet: Pubkey,
    /// Temporary key the browser holds for this room, so plays need no wallet popups.
    pub session_key: Pubkey,
    /// Banked score in 1e-6 units (10_000 = +1.00%).
    pub realized_pnl: i64,
    /// Cards played so far (folds don't count).
    pub plays: u8,
    pub last_play_ts: i64,
    /// Revealed at the buzzer: the whole hand, which cards were used, and the card held.
    pub hand: [u8; HAND_SIZE],
    pub used_mask: u8,
    pub final_card: u8,
    pub final_entry_price: i64,
}

impl Default for PlayerSeat {
    fn default() -> Self {
        PlayerSeat {
            wallet: Pubkey::default(),
            session_key: Pubkey::default(),
            realized_pnl: 0,
            plays: 0,
            last_play_ts: 0,
            hand: [crate::cards::NO_CARD; HAND_SIZE],
            used_mask: 0,
            final_card: crate::cards::NO_CARD,
            final_entry_price: 0,
        }
    }
}

impl PlayerSeat {
    pub const SIZE: usize = 32 + 32 + 8 + 1 + 8 + HAND_SIZE + 1 + 1 + 8; // 96

    pub fn new(wallet: Pubkey, session_key: Pubkey) -> Self {
        PlayerSeat {
            wallet,
            session_key,
            ..Default::default()
        }
    }
}

/// The table. Delegated to MagicBlock's private rollup for the deal and the round, then
/// committed back to Solana at the buzzer.
#[account]
pub struct Arena {
    pub room_id: u64,
    pub creator: Pubkey,
    pub price_feed: Pubkey,
    pub entry_fee: u64,
    pub duration_secs: i64,
    pub max_players: u8,
    pub status: ArenaStatus,
    /// Created on Solana; reset when the room moves to the rollup (drives stale-room aborts).
    pub created_at: i64,
    pub deal_requested_at: i64,
    pub started_at: i64,
    pub ends_at: i64,
    pub start_price: i64,
    pub last_price: i64,
    pub player_count: u8,
    pub winner_index: u8,
    /// Bitmask of every seat tied for the best score.
    pub winner_mask: u8,
    pub players: [PlayerSeat; MAX_PLAYERS],
    pub bump: u8,
}

impl Arena {
    pub const SPACE: usize = 8 // discriminator
        + 8 + 32 + 32 + 8 + 8 // room_id, creator, price_feed, entry_fee, duration_secs
        + 1 + 1 // max_players, status
        + 8 * 6 // created_at, deal_requested_at, started_at, ends_at, start_price, last_price
        + 1 + 1 + 1 // player_count, winner_index, winner_mask
        + PlayerSeat::SIZE * MAX_PLAYERS
        + 1; // bump

    pub fn seat_of(&self, signer: &Pubkey) -> Option<usize> {
        self.players
            .iter()
            .take(self.player_count as usize)
            .position(|s| s.wallet == *signer || s.session_key == *signer)
    }
}

/// A player's private hand. Delegated to the private rollup when they join, sealed before the
/// deal, so only their wallet and session key can read it until the buzzer.
#[account]
pub struct SealedHand {
    pub room_id: u64,
    pub seat_index: u8,
    pub wallet: Pubkey,
    pub session_key: Pubkey,
    pub hand: [u8; HAND_SIZE],
    pub dealt: bool,
    /// Bit i set = card in slot i has been played (each card plays once).
    pub used_mask: u8,
    /// Card currently open (NO_CARD = flat).
    pub active_card: u8,
    pub active_slot: u8,
    /// Price the open card was played at.
    pub entry_price: i64,
    /// True once the private permission exists on the rollup.
    pub sealed: bool,
    pub bump: u8,
}

impl SealedHand {
    pub const SPACE: usize = 8 // discriminator
        + 8 + 1 + 32 + 32 // room_id, seat_index, wallet, session_key
        + HAND_SIZE + 1 + 1 // hand, dealt, used_mask
        + 1 + 1 + 8 // active_card, active_slot, entry_price
        + 1 + 1; // sealed, bump
}

/// Lamports a hand carries onto the rollup to pay for its own private permission.
pub fn hand_permission_rent() -> u64 {
    ephemeral_rollups_sdk::ephemeral_accounts::rent(
        EphemeralPermission::size_of(HAND_PERMISSION_MEMBERS) as u32,
    )
}
