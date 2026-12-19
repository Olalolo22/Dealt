use anchor_lang::prelude::*;

use crate::constants::ARENA_SEED;
use crate::errors::DealtError;
use crate::oracle::read_er_price;
use crate::state::{Arena, ArenaStatus};

/// Rollup: once every hand is dealt, any seated player starts the clock at the live price.
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct BeginRound<'info> {
    pub signer: Signer<'info>,

    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,

    /// CHECK: Checked inside read_er_price against the oracle program and arena.price_feed.
    pub price_feed: UncheckedAccount<'info>,
}

pub fn handle_begin_round(ctx: Context<BeginRound>, room_id: u64) -> Result<()> {
    let arena = &mut ctx.accounts.arena;
    require!(arena.status == ArenaStatus::Dealt, DealtError::RoomNotDealt);
    require!(
        arena.seat_of(&ctx.accounts.signer.key()).is_some(),
        DealtError::UnauthorizedSigner
    );

    let now = Clock::get()?.unix_timestamp;
    let tick = read_er_price(
        &ctx.accounts.price_feed.to_account_info(),
        &arena.price_feed,
        now,
    )?;

    arena.status = ArenaStatus::Live;
    arena.started_at = now;
    arena.ends_at = now
        .checked_add(arena.duration_secs)
        .ok_or(DealtError::MathOverflow)?;
    arena.start_price = tick.price;
    arena.last_price = tick.price;

    emit!(RoundStarted {
        room_id,
        started_at: arena.started_at,
        ends_at: arena.ends_at,
        start_price: tick.price,
    });

    Ok(())
}

#[event]
pub struct RoundStarted {
    pub room_id: u64,
    pub started_at: i64,
    pub ends_at: i64,
    pub start_price: i64,
}
