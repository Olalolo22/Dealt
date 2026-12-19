use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

use crate::cards::{HAND_SIZE, NO_CARD};
use crate::constants::{
    ARENA_SEED, HAND_SEED, MAX_DURATION_SECS, MAX_PLAYERS, MIN_DURATION_SECS, MIN_PLAYERS,
    NO_WINNER, VAULT_SEED,
};
use crate::errors::DealtError;
use crate::oracle::is_supported_feed;
use crate::state::{hand_permission_rent, Arena, ArenaStatus, PlayerSeat, SealedHand, Vault};

#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct CreateRoom<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        init,
        payer = creator,
        space = Vault::SPACE,
        seeds = [VAULT_SEED, &room_id.to_le_bytes()],
        bump,
    )]
    pub vault: Account<'info, Vault>,

    #[account(
        init,
        payer = creator,
        space = Arena::SPACE,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump,
    )]
    pub arena: Account<'info, Arena>,

    /// The creator's private hand (seat 0). Delegated to the private rollup by
    /// `delegate_hand` in the same transaction.
    #[account(
        init,
        payer = creator,
        space = SealedHand::SPACE,
        seeds = [HAND_SEED, &room_id.to_le_bytes(), &0u8.to_le_bytes()],
        bump,
    )]
    pub hand: Account<'info, SealedHand>,

    pub system_program: Program<'info, System>,
}

pub fn handle_create_room(
    ctx: Context<CreateRoom>,
    room_id: u64,
    entry_fee: u64,
    duration_secs: i64,
    max_players: u8,
    price_feed: Pubkey,
    session_key: Pubkey,
) -> Result<()> {
    require!(
        (MIN_DURATION_SECS..=MAX_DURATION_SECS).contains(&duration_secs),
        DealtError::InvalidDuration
    );
    require!(
        max_players >= MIN_PLAYERS && (max_players as usize) <= MAX_PLAYERS,
        DealtError::InvalidMaxPlayers
    );
    require!(is_supported_feed(&price_feed), DealtError::UnsupportedPriceFeed);
    let creator_key = ctx.accounts.creator.key();
    require!(
        session_key != Pubkey::default() && session_key != creator_key,
        DealtError::SessionKeyCollision
    );

    if entry_fee > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            entry_fee,
        )?;
    }

    let vault = &mut ctx.accounts.vault;
    vault.room_id = room_id;
    vault.creator = creator_key;
    vault.entry_fee = entry_fee;
    vault.total_pot = entry_fee;
    vault.claimed = false;
    vault.cancelled = false;
    vault.claimed_mask = 0;
    vault.bump = ctx.bumps.vault;

    let arena = &mut ctx.accounts.arena;
    arena.room_id = room_id;
    arena.creator = creator_key;
    arena.price_feed = price_feed;
    arena.entry_fee = entry_fee;
    arena.duration_secs = duration_secs;
    arena.max_players = max_players;
    arena.status = ArenaStatus::Lobby;
    arena.created_at = Clock::get()?.unix_timestamp;
    arena.deal_requested_at = 0;
    arena.started_at = 0;
    arena.ends_at = 0;
    arena.start_price = 0;
    arena.last_price = 0;
    arena.player_count = 1;
    arena.winner_index = NO_WINNER;
    arena.winner_mask = 0;
    arena.players = [PlayerSeat::default(); MAX_PLAYERS];
    arena.players[0] = PlayerSeat::new(creator_key, session_key);
    arena.bump = ctx.bumps.arena;

    let hand = &mut ctx.accounts.hand;
    hand.room_id = room_id;
    hand.seat_index = 0;
    hand.wallet = creator_key;
    hand.session_key = session_key;
    hand.hand = [NO_CARD; HAND_SIZE];
    hand.dealt = false;
    hand.used_mask = 0;
    hand.active_card = NO_CARD;
    hand.active_slot = NO_CARD;
    hand.entry_price = 0;
    hand.sealed = false;
    hand.bump = ctx.bumps.hand;

    // Pre-fund the hand so it can pay for its own private permission on the rollup.
    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            Transfer {
                from: ctx.accounts.creator.to_account_info(),
                to: ctx.accounts.hand.to_account_info(),
            },
        ),
        hand_permission_rent(),
    )?;

    emit!(RoomCreated {
        room_id,
        creator: creator_key,
        price_feed,
        entry_fee,
        duration_secs,
        max_players,
    });

    Ok(())
}

#[event]
pub struct RoomCreated {
    pub room_id: u64,
    pub creator: Pubkey,
    pub price_feed: Pubkey,
    pub entry_fee: u64,
    pub duration_secs: i64,
    pub max_players: u8,
}
