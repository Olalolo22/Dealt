use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

use crate::cards::{HAND_SIZE, NO_CARD};
use crate::constants::{ARENA_SEED, HAND_SEED, VAULT_SEED};
use crate::errors::DealtError;
use crate::state::{hand_permission_rent, Arena, ArenaStatus, PlayerSeat, SealedHand, Vault};

#[derive(Accounts)]
#[instruction(room_id: u64, session_key: Pubkey, seat_index: u8)]
pub struct JoinRoom<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, &room_id.to_le_bytes()],
        bump = vault.bump,
    )]
    pub vault: Account<'info, Vault>,

    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,

    /// The joiner's private hand. `seat_index` must be the next free seat (checked below).
    #[account(
        init,
        payer = player,
        space = SealedHand::SPACE,
        seeds = [HAND_SEED, &room_id.to_le_bytes(), &seat_index.to_le_bytes()],
        bump,
    )]
    pub hand: Account<'info, SealedHand>,

    pub system_program: Program<'info, System>,
}

pub fn handle_join_room(
    ctx: Context<JoinRoom>,
    room_id: u64,
    session_key: Pubkey,
    seat_index: u8,
) -> Result<()> {
    let vault = &mut ctx.accounts.vault;
    let arena = &mut ctx.accounts.arena;

    require!(
        arena.status == ArenaStatus::Lobby && !vault.cancelled,
        DealtError::RoomNotInLobby
    );
    require!(arena.player_count < arena.max_players, DealtError::RoomFull);

    let player_key = ctx.accounts.player.key();
    require!(
        session_key != Pubkey::default() && session_key != player_key,
        DealtError::SessionKeyCollision
    );
    let count = arena.player_count as usize;
    require!(seat_index as usize == count, DealtError::InvalidHandAccount);

    // Wallets and session keys must be distinct across every seat.
    for seat in arena.players.iter().take(count) {
        require!(seat.wallet != player_key, DealtError::AlreadyJoined);
        require!(
            seat.session_key != player_key
                && seat.wallet != session_key
                && seat.session_key != session_key,
            DealtError::SessionKeyCollision
        );
    }

    let entry_fee = vault.entry_fee;
    if entry_fee > 0 {
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.player.to_account_info(),
                    to: vault.to_account_info(),
                },
            ),
            entry_fee,
        )?;
        vault.total_pot = vault
            .total_pot
            .checked_add(entry_fee)
            .ok_or(DealtError::MathOverflow)?;
    }

    arena.players[count] = PlayerSeat::new(player_key, session_key);
    arena.player_count = arena
        .player_count
        .checked_add(1)
        .ok_or(DealtError::MathOverflow)?;

    let hand = &mut ctx.accounts.hand;
    hand.room_id = room_id;
    hand.seat_index = seat_index;
    hand.wallet = player_key;
    hand.session_key = session_key;
    hand.hand = [NO_CARD; HAND_SIZE];
    hand.dealt = false;
    hand.used_mask = 0;
    hand.active_card = NO_CARD;
    hand.active_slot = NO_CARD;
    hand.entry_price = 0;
    hand.sealed = false;
    hand.bump = ctx.bumps.hand;

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.key(),
            Transfer {
                from: ctx.accounts.player.to_account_info(),
                to: ctx.accounts.hand.to_account_info(),
            },
        ),
        hand_permission_rent(),
    )?;

    emit!(PlayerJoined {
        room_id,
        player: player_key,
        seat_index,
        total_pot: vault.total_pot,
    });

    Ok(())
}

#[event]
pub struct PlayerJoined {
    pub room_id: u64,
    pub player: Pubkey,
    pub seat_index: u8,
    pub total_pot: u64,
}
