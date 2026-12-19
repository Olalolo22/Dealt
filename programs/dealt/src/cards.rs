//! The deck: what a card is, how a hand is dealt from MagicBlock VRF randomness, and how a
//! played card turns a price move into a score.
//!
//! A card id is one byte: bit 0 is the direction (0 = long, 1 = short) and bits 1-2 are the
//! leverage tier. So there are 8 cards: Long/Short x 5x/10x/25x/50x.

use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

use crate::constants::{PNL_SCALE, POS_LONG, POS_SHORT};
use crate::errors::DealtError;

/// Cards in a hand.
pub const HAND_SIZE: usize = 5;
/// "No card": flat (no open trade), or an unused slot.
pub const NO_CARD: u8 = u8::MAX;
/// Slot value for `play_card` that folds the open card and goes flat.
pub const FOLD: u8 = u8::MAX;
/// Distinct card ids (0..CARD_KINDS).
pub const CARD_KINDS: u8 = 8;

/// Leverage per tier.
pub const TIER_LEVERAGE: [u8; 4] = [5, 10, 25, 50];
/// Draw odds per tier, out of 100: 5x common, 10x common, 25x rare, 50x epic.
pub const TIER_WEIGHTS: [u16; 4] = [40, 35, 18, 7];

/// Domain separator so a hand can never collide with any other use of the same randomness.
const DEAL_DOMAIN: &[u8] = b"dealt:hand:v1";

pub fn make_card(short: bool, tier: u8) -> u8 {
    (tier << 1) | (short as u8)
}

pub fn is_valid_card(card: u8) -> bool {
    card < CARD_KINDS
}

pub fn card_direction(card: u8) -> i8 {
    if card & 1 == 0 {
        POS_LONG
    } else {
        POS_SHORT
    }
}

pub fn card_tier(card: u8) -> u8 {
    card >> 1
}

pub fn card_leverage(card: u8) -> u8 {
    TIER_LEVERAGE[(card_tier(card) & 0b11) as usize]
}

/// Maps a roll in 0..100 onto a tier using `TIER_WEIGHTS`.
pub fn tier_from_roll(roll: u16) -> u8 {
    let mut acc: u16 = 0;
    for (tier, weight) in TIER_WEIGHTS.iter().enumerate() {
        acc += *weight;
        if roll < acc {
            return tier as u8;
        }
    }
    (TIER_WEIGHTS.len() - 1) as u8
}

/// Deals one player's hand from the room's single VRF output.
///
/// Every seat's hand comes from the same randomness, hashed with the seat index, so one
/// request deals the whole table and nobody can re-roll. Rules that keep it a trading game
/// and not a coin flip:
/// - every hand holds at least one long card and at least one short card, so you can always
///   trade the direction the market actually goes;
/// - the hand is sorted, so a card's slot leaks nothing about how it was drawn.
pub fn deal_hand(randomness: &[u8; 32], seat_index: u8) -> [u8; HAND_SIZE] {
    let h = hashv(&[DEAL_DOMAIN, randomness.as_ref(), &[seat_index]]).to_bytes();
    let mut hand = [NO_CARD; HAND_SIZE];
    for (slot, card) in hand.iter_mut().enumerate() {
        let roll = u16::from_le_bytes([h[slot * 2], h[slot * 2 + 1]]) % 100;
        let tier = tier_from_roll(roll);
        let short = match slot {
            0 => false,
            1 => true,
            _ => h[16 + slot] & 1 == 1,
        };
        *card = make_card(short, tier);
    }
    hand.sort_unstable();
    hand
}

/// Score change from holding `card` between `entry_price` and `current_price`, in 1e-6 units
/// (10_000 = +1.00%). The card sets both the direction and the leverage.
pub fn compute_pnl_delta(card: u8, entry_price: i64, current_price: i64) -> Result<i64> {
    if card == NO_CARD || entry_price <= 0 {
        return Ok(0);
    }
    require!(is_valid_card(card), DealtError::InvalidCardSlot);
    require!(current_price > 0, DealtError::StaleOrInvalidPrice);

    let price_diff = (current_price as i128)
        .checked_sub(entry_price as i128)
        .ok_or(DealtError::MathOverflow)?;
    let num = (card_direction(card) as i128)
        .checked_mul(card_leverage(card) as i128)
        .and_then(|v| v.checked_mul(price_diff))
        .and_then(|v| v.checked_mul(PNL_SCALE))
        .ok_or(DealtError::MathOverflow)?;
    let delta = num
        .checked_div(entry_price as i128)
        .ok_or(DealtError::MathOverflow)?;

    i64::try_from(delta).map_err(|_| error!(DealtError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG_5X: u8 = 0;
    const SHORT_5X: u8 = 1;
    const LONG_50X: u8 = 6;
    const SHORT_25X: u8 = 5;

    #[test]
    fn card_encoding_round_trips() {
        for tier in 0..4u8 {
            for short in [false, true] {
                let c = make_card(short, tier);
                assert!(is_valid_card(c));
                assert_eq!(card_tier(c), tier);
                assert_eq!(card_direction(c), if short { POS_SHORT } else { POS_LONG });
                assert_eq!(card_leverage(c), TIER_LEVERAGE[tier as usize]);
            }
        }
        assert!(!is_valid_card(CARD_KINDS));
        assert_eq!(card_leverage(LONG_50X), 50);
        assert_eq!(card_direction(SHORT_25X), POS_SHORT);
    }

    #[test]
    fn tier_weights_sum_to_100_and_map_rolls() {
        assert_eq!(TIER_WEIGHTS.iter().sum::<u16>(), 100);
        assert_eq!(tier_from_roll(0), 0);
        assert_eq!(tier_from_roll(39), 0);
        assert_eq!(tier_from_roll(40), 1);
        assert_eq!(tier_from_roll(74), 1);
        assert_eq!(tier_from_roll(75), 2);
        assert_eq!(tier_from_roll(92), 2);
        assert_eq!(tier_from_roll(93), 3);
        assert_eq!(tier_from_roll(99), 3);
    }

    #[test]
    fn every_hand_has_a_long_and_a_short_and_is_sorted() {
        for seed in 0..500u32 {
            let mut randomness = [0u8; 32];
            randomness[..4].copy_from_slice(&seed.to_le_bytes());
            for seat in 0..6u8 {
                let hand = deal_hand(&randomness, seat);
                assert!(hand.iter().all(|c| is_valid_card(*c)));
                assert!(hand.iter().any(|c| card_direction(*c) == POS_LONG));
                assert!(hand.iter().any(|c| card_direction(*c) == POS_SHORT));
                assert!(hand.windows(2).all(|w| w[0] <= w[1]));
            }
        }
    }

    #[test]
    fn seats_get_different_hands_from_the_same_randomness() {
        let randomness = [7u8; 32];
        let hands: Vec<_> = (0..6u8).map(|s| deal_hand(&randomness, s)).collect();
        let distinct = hands
            .iter()
            .enumerate()
            .filter(|(i, h)| hands.iter().skip(i + 1).all(|o| o != *h))
            .count();
        assert!(distinct >= 5, "hands should almost never repeat");
        // Deterministic: same input, same hand (anyone can re-check the deal).
        assert_eq!(deal_hand(&randomness, 3), deal_hand(&randomness, 3));
    }

    #[test]
    fn tier_frequencies_match_the_published_odds() {
        let mut counts = [0u32; 4];
        let mut total = 0u32;
        for seed in 0..4000u32 {
            let mut randomness = [0u8; 32];
            randomness[..4].copy_from_slice(&seed.to_le_bytes());
            for c in deal_hand(&randomness, 0) {
                counts[card_tier(c) as usize] += 1;
                total += 1;
            }
        }
        for (tier, weight) in TIER_WEIGHTS.iter().enumerate() {
            let pct = counts[tier] as f64 * 100.0 / total as f64;
            assert!(
                (pct - *weight as f64).abs() < 1.5,
                "tier {tier}: {pct:.2}% vs {weight}%"
            );
        }
    }

    #[test]
    fn leverage_comes_from_the_card() {
        // +0.5% move: 5x long = +2.5%, 50x long = +25%, 5x short = -2.5%
        assert_eq!(compute_pnl_delta(LONG_5X, 10_000_000_000, 10_050_000_000).unwrap(), 25_000);
        assert_eq!(compute_pnl_delta(LONG_50X, 10_000_000_000, 10_050_000_000).unwrap(), 250_000);
        assert_eq!(compute_pnl_delta(SHORT_5X, 10_000_000_000, 10_050_000_000).unwrap(), -25_000);
        // -0.2% move: 25x short = +5%
        assert_eq!(compute_pnl_delta(SHORT_25X, 10_000_000_000, 9_980_000_000).unwrap(), 50_000);
    }

    #[test]
    fn flat_scores_nothing() {
        assert_eq!(compute_pnl_delta(NO_CARD, 10_000_000_000, 12_000_000_000).unwrap(), 0);
        assert_eq!(compute_pnl_delta(LONG_5X, 0, 12_000_000_000).unwrap(), 0);
    }
}
