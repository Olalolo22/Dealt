use anchor_lang::prelude::*;

use crate::cards::{compute_pnl_delta, FOLD, HAND_SIZE, NO_CARD};
use crate::constants::{ARENA_SEED, HAND_SEED};
use crate::errors::DealtError;
use crate::oracle::read_er_price;
use crate::state::{Arena, ArenaStatus, SealedHand};

/// Rollup: play a card from your hand (or fold to flat). Instant and free, signed by the
/// browser's session key so there is no wallet popup.
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct PlayCard<'info> {
    /// The seat's session key or wallet.
    pub signer: Signer<'info>,

    /// Public scoreboard: banked score and number of cards played. No card details.
    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,

    /// The signer's sealed hand.
    #[account(
        mut,
        seeds = [HAND_SEED, &room_id.to_le_bytes(), &hand.seat_index.to_le_bytes()],
        bump = hand.bump,
    )]
    pub hand: Account<'info, SealedHand>,

    /// CHECK: Checked inside read_er_price against the oracle program and arena.price_feed.
    pub price_feed: UncheckedAccount<'info>,
}

/// What a play does to a hand. Pure, so it is unit-tested without a validator.
#[derive(Debug, PartialEq, Eq)]
pub struct PlayOutcome {
    pub closed_card: u8,
    pub closed_entry: i64,
    pub new_card: u8,
    pub new_slot: u8,
    pub new_entry: i64,
    pub used_mask: u8,
    pub counts_as_play: bool,
}

pub fn resolve_play(
    hand: &[u8; HAND_SIZE],
    used_mask: u8,
    active_card: u8,
    entry_price: i64,
    slot: u8,
    price: i64,
) -> Result<PlayOutcome> {
    if slot == FOLD {
        require!(active_card != NO_CARD, DealtError::AlreadyFlat);
        return Ok(PlayOutcome {
            closed_card: active_card,
            closed_entry: entry_price,
            new_card: NO_CARD,
            new_slot: NO_CARD,
            new_entry: 0,
            used_mask,
            counts_as_play: false,
        });
    }
    require!((slot as usize) < HAND_SIZE, DealtError::InvalidCardSlot);
    let bit = 1u8 << slot;
    require!(used_mask & bit == 0, DealtError::CardAlreadyPlayed);
    let card = hand[slot as usize];
    require!(card != NO_CARD, DealtError::InvalidCardSlot);
    Ok(PlayOutcome {
        closed_card: active_card,
        closed_entry: entry_price,
        new_card: card,
        new_slot: slot,
        new_entry: price,
        used_mask: used_mask | bit,
        counts_as_play: true,
    })
}

pub fn handle_play_card(ctx: Context<PlayCard>, room_id: u64, slot: u8) -> Result<()> {
    let signer_key = ctx.accounts.signer.key();
    let seat_idx = ctx.accounts.hand.seat_index as usize;
    {
        let arena = &ctx.accounts.arena;
        let hand = &ctx.accounts.hand;
        require!(
            hand.room_id == room_id && seat_idx < arena.player_count as usize,
            DealtError::InvalidHandAccount
        );
        require_keys_eq!(
            arena.players[seat_idx].wallet,
            hand.wallet,
            DealtError::InvalidHandAccount
        );
        require!(
            signer_key == hand.session_key || signer_key == hand.wallet,
            DealtError::UnauthorizedSigner
        );
        require!(hand.dealt, DealtError::RoomNotDealt);
    }

    let arena = &mut ctx.accounts.arena;
    let hand = &mut ctx.accounts.hand;

    require!(arena.status == ArenaStatus::Live, DealtError::RoomNotLive);
    let now = Clock::get()?.unix_timestamp;
    require!(now <= arena.ends_at, DealtError::RoundExpired);

    let tick = read_er_price(
        &ctx.accounts.price_feed.to_account_info(),
        &arena.price_feed,
        now,
    )?;

    let outcome = resolve_play(
        &hand.hand,
        hand.used_mask,
        hand.active_card,
        hand.entry_price,
        slot,
        tick.price,
    )?;

    // Bank the card being closed (public score), then open the new one (private).
    let delta = compute_pnl_delta(outcome.closed_card, outcome.closed_entry, tick.price)?;
    hand.active_card = outcome.new_card;
    hand.active_slot = outcome.new_slot;
    hand.entry_price = outcome.new_entry;
    hand.used_mask = outcome.used_mask;

    let seat = &mut arena.players[seat_idx];
    seat.realized_pnl = seat
        .realized_pnl
        .checked_add(delta)
        .ok_or(DealtError::MathOverflow)?;
    if outcome.counts_as_play {
        seat.plays = seat.plays.saturating_add(1);
    }
    seat.last_play_ts = now;

    let player = seat.wallet;
    let realized_pnl = seat.realized_pnl;
    let plays = seat.plays;
    arena.last_price = tick.price;

    // Only public facts: no card, no direction, no entry price.
    emit!(CardPlayed {
        room_id,
        player,
        realized_pnl,
        plays,
    });

    Ok(())
}

#[event]
pub struct CardPlayed {
    pub room_id: u64,
    pub player: Pubkey,
    pub realized_pnl: i64,
    pub plays: u8,
}

#[cfg(test)]
mod tests {
    use super::*;

    const HAND: [u8; HAND_SIZE] = [0, 1, 2, 5, 6]; // L5 S5 L10 S25 L50

    #[test]
    fn playing_a_card_opens_it_and_spends_it() {
        let o = resolve_play(&HAND, 0, NO_CARD, 0, 4, 100).unwrap();
        assert_eq!(o.new_card, 6);
        assert_eq!(o.new_slot, 4);
        assert_eq!(o.new_entry, 100);
        assert_eq!(o.used_mask, 0b1_0000);
        assert_eq!(o.closed_card, NO_CARD);
        assert!(o.counts_as_play);
    }

    #[test]
    fn switching_closes_the_old_card() {
        let o = resolve_play(&HAND, 0b1_0000, 6, 100, 1, 120).unwrap();
        assert_eq!(o.closed_card, 6);
        assert_eq!(o.closed_entry, 100);
        assert_eq!(o.new_card, 1);
        assert_eq!(o.used_mask, 0b1_0010);
    }

    #[test]
    fn a_card_plays_only_once() {
        assert!(resolve_play(&HAND, 0b0_0100, NO_CARD, 0, 2, 100).is_err());
    }

    #[test]
    fn fold_goes_flat_without_spending_a_card() {
        let o = resolve_play(&HAND, 0b0_0001, 0, 100, FOLD, 110).unwrap();
        assert_eq!(o.new_card, NO_CARD);
        assert_eq!(o.new_entry, 0);
        assert_eq!(o.used_mask, 0b0_0001);
        assert!(!o.counts_as_play);
        // Can't fold when already flat.
        assert!(resolve_play(&HAND, 0, NO_CARD, 0, FOLD, 110).is_err());
    }

    #[test]
    fn bad_slots_are_rejected() {
        assert!(resolve_play(&HAND, 0, NO_CARD, 0, 5, 100).is_err());
        assert!(resolve_play(&HAND, 0, NO_CARD, 0, 200, 100).is_err());
        let empty = [NO_CARD; HAND_SIZE];
        assert!(resolve_play(&empty, 0, NO_CARD, 0, 0, 100).is_err());
    }
}
