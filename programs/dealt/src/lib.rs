//! Dealt: rip a pack of trades, play them against the live market, best hand takes the pot.
//!
//! Flow
//! 1. Solana: `create_room` / `join_room` stake into the vault and make each player's sealed
//!    hand; `delegate_hand` moves the hand onto MagicBlock's private rollup in the same tx.
//! 2. Solana: the creator calls `start_and_delegate` to move the table onto the rollup.
//! 3. Rollup: `deal_hands` seals every hand and asks MagicBlock VRF for one random value;
//!    VRF calls back `callback_deal_hands`, which deals five cards into each sealed hand.
//! 4. Rollup: `begin_round` starts the clock at the live Pyth price; players `play_card`
//!    (each card plays once, `255` folds to flat) with no fees and no popups.
//! 5. Rollup: `finish_round` at the buzzer closes every card, reveals every hand, picks the
//!    winner and sends everything back to Solana; `claim_payout` pays from the vault.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod cards;
pub mod constants;
pub mod errors;
pub mod instructions;
pub mod oracle;
pub mod state;

use instructions::*;

declare_id!("C123uzcNUPMMSp2cG92HdXab5MSTf9J5dtJySE2hagtR");

#[ephemeral]
#[program]
pub mod dealt {
    use super::*;

    /// Solana: create a table (2-6 seats; a duel is 2), stake the entry, take seat 0.
    pub fn create_room(
        ctx: Context<CreateRoom>,
        room_id: u64,
        entry_fee: u64,
        duration_secs: i64,
        max_players: u8,
        price_feed: Pubkey,
        session_key: Pubkey,
    ) -> Result<()> {
        instructions::create_room::handle_create_room(
            ctx,
            room_id,
            entry_fee,
            duration_secs,
            max_players,
            price_feed,
            session_key,
        )
    }

    /// Solana: join an open table at the next free seat and stake the entry.
    pub fn join_room(
        ctx: Context<JoinRoom>,
        room_id: u64,
        session_key: Pubkey,
        seat_index: u8,
    ) -> Result<()> {
        instructions::join_room::handle_join_room(ctx, room_id, session_key, seat_index)
    }

    /// Solana: move a player's hand onto the private rollup (same tx as create/join).
    pub fn delegate_hand(ctx: Context<DelegateHand>, room_id: u64, seat_index: u8) -> Result<()> {
        instructions::delegate_hand::handle_delegate_hand(ctx, room_id, seat_index)
    }

    /// Solana: cancel a table nobody else joined and refund the creator.
    pub fn cancel_room(ctx: Context<CancelRoom>, room_id: u64) -> Result<()> {
        instructions::cancel_room::handle_cancel_room(ctx, room_id)
    }

    /// Solana: the creator locks the table and moves it onto the private rollup.
    /// remaining_accounts: every hand in seat order, each already delegated.
    pub fn start_and_delegate(ctx: Context<StartAndDelegate>, room_id: u64) -> Result<()> {
        instructions::start_and_delegate::handle_start_and_delegate(ctx, room_id)
    }

    /// Rollup: seal every hand and request one VRF value to deal the table.
    /// remaining_accounts: [hands.., permissions..] in seat order.
    pub fn deal_hands<'info>(
        ctx: Context<'info, DealHands<'info>>,
        room_id: u64,
        client_seed: [u8; 32],
    ) -> Result<()> {
        instructions::deal_hands::handle_deal_hands(ctx, room_id, client_seed)
    }

    /// Rollup, VRF only: deal five cards into every sealed hand.
    /// remaining_accounts: hands in seat order.
    pub fn callback_deal_hands<'info>(
        ctx: Context<'info, CallbackDealHands<'info>>,
        randomness: [u8; 32],
    ) -> Result<()> {
        instructions::callback_deal_hands::handle_callback_deal_hands(ctx, randomness)
    }

    /// Rollup: start the clock at the live price once every hand is dealt.
    pub fn begin_round(ctx: Context<BeginRound>, room_id: u64) -> Result<()> {
        instructions::begin_round::handle_begin_round(ctx, room_id)
    }

    /// Rollup: play the card in `slot` (0-4), or `255` to fold to flat.
    pub fn play_card(ctx: Context<PlayCard>, room_id: u64, slot: u8) -> Result<()> {
        instructions::play_card::handle_play_card(ctx, room_id, slot)
    }

    /// Rollup: the buzzer. Close, reveal, pick the winner, commit back to Solana.
    /// remaining_accounts: hands in seat order.
    pub fn finish_round<'info>(
        ctx: Context<'info, FinishRound<'info>>,
        room_id: u64,
    ) -> Result<()> {
        instructions::finish_round::handle_finish_round(ctx, room_id)
    }

    /// Rollup: abort a table that never went live, after the timeout. Unlocks refunds.
    pub fn abort_stale_room(ctx: Context<AbortStaleRoom>, room_id: u64) -> Result<()> {
        instructions::abort_stale_room::handle_abort_stale_room(ctx, room_id)
    }

    /// Solana: any seated player can abort a joined table the creator never started.
    pub fn abort_stale_lobby(ctx: Context<AbortStaleLobby>, room_id: u64) -> Result<()> {
        instructions::abort_stale_lobby::handle_abort_stale_lobby(ctx, room_id)
    }

    /// Solana: pay a winner (or a tie share, or a refund) from the vault.
    pub fn claim_payout(ctx: Context<ClaimPayout>, room_id: u64, seat_index: u8) -> Result<()> {
        instructions::claim_payout::handle_claim_payout(ctx, room_id, seat_index)
    }
}

#[cfg(test)]
mod layout_tests {
    use super::*;
    use crate::cards::{HAND_SIZE, NO_CARD};
    use crate::instructions::claim_payout::compute_seat_payout;
    use crate::state::{Arena, ArenaStatus, PlayerSeat, SealedHand, Vault};
    use anchor_lang::Discriminator;

    #[test]
    fn account_sizes_match_their_serialized_bytes() {
        let vault = Vault {
            room_id: 1,
            creator: Pubkey::default(),
            entry_fee: 1,
            total_pot: 2,
            claimed: false,
            cancelled: false,
            claimed_mask: 0,
            bump: 255,
        };
        let mut bytes = Vec::new();
        vault.try_serialize(&mut bytes).unwrap();
        assert_eq!(bytes.len(), Vault::SPACE);

        let arena = Arena {
            room_id: 1,
            creator: Pubkey::default(),
            price_feed: Pubkey::default(),
            entry_fee: 1,
            duration_secs: 60,
            max_players: 6,
            status: ArenaStatus::Lobby,
            created_at: 0,
            deal_requested_at: 0,
            started_at: 0,
            ends_at: 0,
            start_price: 0,
            last_price: 0,
            player_count: 2,
            winner_index: 255,
            winner_mask: 0,
            players: [PlayerSeat::default(); 6],
            bump: 255,
        };
        let mut bytes = Vec::new();
        arena.try_serialize(&mut bytes).unwrap();
        assert_eq!(bytes.len(), Arena::SPACE);
        assert_eq!(PlayerSeat::SIZE, 96);

        let hand = SealedHand {
            room_id: 1,
            seat_index: 5,
            wallet: Pubkey::default(),
            session_key: Pubkey::default(),
            hand: [NO_CARD; HAND_SIZE],
            dealt: false,
            used_mask: 0,
            active_card: NO_CARD,
            active_slot: NO_CARD,
            entry_price: 0,
            sealed: false,
            bump: 254,
        };
        let mut bytes = Vec::new();
        hand.try_serialize(&mut bytes).unwrap();
        assert_eq!(bytes.len(), SealedHand::SPACE);
        assert_eq!(SealedHand::DISCRIMINATOR.len(), 8);
    }

    #[test]
    fn tie_split_and_refund_math() {
        let mask = 0b0000_0111;
        assert_eq!(compute_seat_payout(ArenaStatus::Finished, 100, 33, mask, 0, 0, 3).unwrap(), 34);
        assert_eq!(compute_seat_payout(ArenaStatus::Finished, 100, 33, mask, 0, 1, 3).unwrap(), 33);
        assert!(compute_seat_payout(ArenaStatus::Finished, 100, 50, 0b01, 0, 1, 2).is_err());
        assert_eq!(compute_seat_payout(ArenaStatus::Aborted, 100, 50, 0, 255, 1, 2).unwrap(), 50);
        assert!(compute_seat_payout(ArenaStatus::Live, 100, 50, 0b01, 0, 0, 2).is_err());
    }
}

/// Writes sample accounts for the web client's decoder check (scripts/test-codec.ts).
/// Run: DEALT_WRITE_FIXTURES=1 cargo test -p dealt write_client_fixtures
#[cfg(test)]
mod client_fixtures {
    use super::*;
    use crate::cards::{deal_hand, NO_CARD};
    use crate::state::{Arena, ArenaStatus, PlayerSeat, SealedHand, Vault};

    fn key(b: u8) -> Pubkey {
        Pubkey::new_from_array([b; 32])
    }

    #[test]
    fn write_client_fixtures() {
        let mut players = [PlayerSeat::default(); 6];
        players[0] = PlayerSeat {
            wallet: key(1),
            session_key: key(2),
            realized_pnl: 123_456,
            plays: 3,
            last_play_ts: 1_800_000_050,
            hand: deal_hand(&[9u8; 32], 0),
            used_mask: 0b1_0101,
            final_card: 6,
            final_entry_price: 7_012_345_678,
        };
        players[1] = PlayerSeat {
            wallet: key(3),
            session_key: key(4),
            realized_pnl: -98_765,
            plays: 1,
            last_play_ts: 1_800_000_040,
            hand: deal_hand(&[9u8; 32], 1),
            used_mask: 0b0_0010,
            final_card: NO_CARD,
            final_entry_price: 0,
        };
        let arena = Arena {
            room_id: 4_503_599_627_370_501,
            creator: key(1),
            price_feed: crate::constants::SOL_USD_FEED,
            entry_fee: 10_000_000,
            duration_secs: 60,
            max_players: 2,
            status: ArenaStatus::Finished,
            created_at: 1_800_000_000,
            deal_requested_at: 1_800_000_005,
            started_at: 1_800_000_010,
            ends_at: 1_800_000_070,
            start_price: 7_000_000_000,
            last_price: 7_050_000_000,
            player_count: 2,
            winner_index: 0,
            winner_mask: 0b01,
            players,
            bump: 251,
        };
        let hand = SealedHand {
            room_id: 4_503_599_627_370_501,
            seat_index: 1,
            wallet: key(3),
            session_key: key(4),
            hand: deal_hand(&[9u8; 32], 1),
            dealt: true,
            used_mask: 0b0_0010,
            active_card: 3,
            active_slot: 1,
            entry_price: 7_020_000_000,
            sealed: true,
            bump: 250,
        };
        let vault = Vault {
            room_id: 4_503_599_627_370_501,
            creator: key(1),
            entry_fee: 10_000_000,
            total_pot: 20_000_000,
            claimed: false,
            cancelled: false,
            claimed_mask: 0b01,
            bump: 249,
        };
        let mut a = Vec::new();
        arena.try_serialize(&mut a).unwrap();
        let mut h = Vec::new();
        hand.try_serialize(&mut h).unwrap();
        let mut v = Vec::new();
        vault.try_serialize(&mut v).unwrap();
        if std::env::var("DEALT_WRITE_FIXTURES").is_ok() {
            let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../app/scripts/fixtures");
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(format!("{dir}/arena.bin"), &a).unwrap();
            std::fs::write(format!("{dir}/hand.bin"), &h).unwrap();
            std::fs::write(format!("{dir}/vault.bin"), &v).unwrap();
            let hands: Vec<String> = (0..6u8)
                .map(|s| format!("{:?}", deal_hand(&[9u8; 32], s)))
                .collect();
            std::fs::write(format!("{dir}/deal.txt"), hands.join("\n")).unwrap();
        }
    }
}
