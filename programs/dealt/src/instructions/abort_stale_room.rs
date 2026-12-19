use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::commit;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use crate::constants::{ARENA_SEED, STALE_ROOM_TIMEOUT_SECS};
use crate::errors::DealtError;
use crate::state::{Arena, ArenaStatus};

/// Rollup escape hatch: if a table on the rollup never goes live (nobody dealt, the
/// randomness never came back, or nobody started after the deal), anyone can abort it after
/// `STALE_ROOM_TIMEOUT_SECS`. The table returns to Solana and every seat gets its stake back
/// through `claim_payout`.
#[commit]
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct AbortStaleRoom<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,
}

pub fn stale_since(arena: &Arena) -> i64 {
    arena.created_at.max(arena.deal_requested_at)
}

pub fn handle_abort_stale_room(ctx: Context<AbortStaleRoom>, room_id: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    {
        let arena = &mut ctx.accounts.arena;
        require!(
            matches!(
                arena.status,
                ArenaStatus::Lobby | ArenaStatus::Dealing | ArenaStatus::Dealt
            ),
            DealtError::RoomNotInLobby
        );
        let timeout_at = stale_since(arena)
            .checked_add(STALE_ROOM_TIMEOUT_SECS)
            .ok_or(DealtError::MathOverflow)?;
        require!(now >= timeout_at, DealtError::StaleTimeoutNotReached);

        arena.status = ArenaStatus::Aborted;
        arena.winner_mask = 0;
    }

    ctx.accounts.arena.exit(&crate::ID)?;

    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.arena.to_account_info()])
    .build_and_invoke()?;

    emit!(RoomAborted {
        room_id,
        aborted_at: now,
    });

    Ok(())
}

#[event]
pub struct RoomAborted {
    pub room_id: u64,
    pub aborted_at: i64,
}
