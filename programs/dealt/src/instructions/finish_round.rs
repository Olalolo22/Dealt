use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::commit;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use crate::cards::compute_pnl_delta;
use crate::constants::{ARENA_SEED, HAND_SEED, SETTLE_GRACE_SECS};
use crate::errors::DealtError;
use crate::oracle::read_er_price;
use crate::state::{Arena, ArenaStatus, SealedHand};

/// Rollup: the buzzer. Closes every open card, reveals every hand on the public scoreboard,
/// picks the winner(s), and sends the table and the hands back to Solana for payout.
/// Anyone can call it once the clock has run out.
///
/// remaining_accounts: [hand_0 .. hand_{n-1}] in seat order.
#[commit]
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct FinishRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,

    /// CHECK: Checked inside read_er_price when within the grace window.
    pub price_feed: UncheckedAccount<'info>,
}

/// The closing price: the live price if settled within `SETTLE_GRACE_SECS` of the buzzer
/// (and published within it), otherwise the last traded price, so nobody can wait for a
/// better close.
pub fn resolve_closing_price(
    now: i64,
    ends_at: i64,
    last_price: i64,
    oracle_tick: Option<(i64, i64)>,
) -> Result<i64> {
    let grace_deadline = ends_at
        .checked_add(SETTLE_GRACE_SECS)
        .ok_or(DealtError::MathOverflow)?;

    if now <= grace_deadline {
        if let Some((price, publish_time)) = oracle_tick {
            if price > 0 && publish_time <= grace_deadline {
                return Ok(price);
            }
        }
    }

    require!(last_price > 0, DealtError::StaleOrInvalidPrice);
    Ok(last_price)
}

/// Returns (bitmask of every seat tied for the best score, lowest tied seat index).
pub fn winners(scores: &[i64]) -> (u8, u8) {
    let best = scores.iter().copied().max().unwrap_or(0);
    let mut mask = 0u8;
    let mut first = u8::MAX;
    for (idx, score) in scores.iter().enumerate() {
        if *score == best {
            mask |= 1u8 << idx;
            if first == u8::MAX {
                first = idx as u8;
            }
        }
    }
    (mask, first)
}

pub fn handle_finish_round<'info>(
    ctx: Context<'info, FinishRound<'info>>,
    room_id: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;

    let (winner_wallet, winner_pnl, final_price, winner_index, winner_mask) = {
        let arena = &mut ctx.accounts.arena;
        require!(arena.status == ArenaStatus::Live, DealtError::RoomNotLive);
        require!(now >= arena.ends_at, DealtError::RoundStillActive);

        let grace_deadline = arena
            .ends_at
            .checked_add(SETTLE_GRACE_SECS)
            .ok_or(DealtError::MathOverflow)?;
        let oracle_tick = if now <= grace_deadline {
            let t = read_er_price(
                &ctx.accounts.price_feed.to_account_info(),
                &arena.price_feed,
                now,
            )?;
            Some((t.price, t.publish_time))
        } else {
            None
        };
        let closing_price =
            resolve_closing_price(now, arena.ends_at, arena.last_price, oracle_tick)?;

        let count = arena.player_count as usize;
        require!(
            ctx.remaining_accounts.len() == count,
            DealtError::MissingHandAccounts
        );

        let room_id_bytes = room_id.to_le_bytes();
        let mut scores = [0i64; crate::constants::MAX_PLAYERS];
        for idx in 0..count {
            let hand_info = &ctx.remaining_accounts[idx];
            let (hand_pda, _) = Pubkey::find_program_address(
                &[HAND_SEED, room_id_bytes.as_ref(), &(idx as u8).to_le_bytes()],
                &crate::ID,
            );
            require_keys_eq!(hand_info.key(), hand_pda, DealtError::InvalidHandAccount);
            require_keys_eq!(*hand_info.owner, crate::ID, DealtError::InvalidHandAccount);
            let sealed = {
                let data = hand_info.try_borrow_data()?;
                SealedHand::try_deserialize(&mut &data[..])
                    .map_err(|_| error!(DealtError::InvalidHandAccount))?
            };
            require!(
                sealed.room_id == room_id && sealed.seat_index as usize == idx,
                DealtError::InvalidHandAccount
            );

            let seat = &mut arena.players[idx];
            let delta =
                compute_pnl_delta(sealed.active_card, sealed.entry_price, closing_price)?;
            seat.realized_pnl = seat
                .realized_pnl
                .checked_add(delta)
                .ok_or(DealtError::MathOverflow)?;
            // The reveal: the whole hand, what was used, and the card held at the buzzer.
            seat.hand = sealed.hand;
            seat.used_mask = sealed.used_mask;
            seat.final_card = sealed.active_card;
            seat.final_entry_price = sealed.entry_price;
            scores[idx] = seat.realized_pnl;
        }

        let (mask, first) = winners(&scores[..count]);
        arena.status = ArenaStatus::Finished;
        arena.last_price = closing_price;
        arena.winner_index = first;
        arena.winner_mask = mask;

        (
            arena.players[first as usize].wallet,
            arena.players[first as usize].realized_pnl,
            closing_price,
            first,
            mask,
        )
    };

    // Write the final table before committing, so the rollup snapshots the result.
    ctx.accounts.arena.exit(&crate::ID)?;

    let mut to_undelegate: Vec<AccountInfo> = Vec::with_capacity(1 + ctx.remaining_accounts.len());
    to_undelegate.push(ctx.accounts.arena.to_account_info());
    to_undelegate.extend(ctx.remaining_accounts.iter().cloned());

    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&to_undelegate)
    .build_and_invoke()?;

    emit!(RoundFinished {
        room_id,
        winner: winner_wallet,
        winner_index,
        winner_mask,
        winner_pnl,
        final_price,
    });

    Ok(())
}

#[event]
pub struct RoundFinished {
    pub room_id: u64,
    pub winner: Pubkey,
    pub winner_index: u8,
    pub winner_mask: u8,
    pub winner_pnl: i64,
    pub final_price: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_price_cannot_be_shopped_after_the_grace_window() {
        let ends_at = 1_000;
        let last = 7_000_000_000;
        let live = 7_050_000_000;
        assert_eq!(resolve_closing_price(1_002, ends_at, last, Some((live, 1_002))).unwrap(), live);
        assert_eq!(resolve_closing_price(1_010, ends_at, last, Some((live, 1_010))).unwrap(), last);
        assert_eq!(resolve_closing_price(1_003, ends_at, last, Some((live, 1_005))).unwrap(), last);
    }

    #[test]
    fn best_score_wins_and_ties_split() {
        assert_eq!(winners(&[10, 50, -5]), (0b010, 1));
        assert_eq!(winners(&[30, 30]), (0b11, 0));
        assert_eq!(winners(&[-1, -1, -3, -1]), (0b1011, 0));
        assert_eq!(winners(&[0, 0]), (0b11, 0));
    }
}
