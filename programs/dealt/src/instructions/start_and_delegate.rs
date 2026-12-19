use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

use crate::constants::{ARENA_SEED, HAND_SEED, MIN_PLAYERS, PINNED_ER_VALIDATOR};
use crate::errors::DealtError;
use crate::state::{Arena, ArenaStatus};

/// Solana: the creator locks the table and moves it onto the private rollup.
/// remaining_accounts: every hand PDA in seat order, each already delegated.
#[delegate]
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct StartAndDelegate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: Checked by PDA derivation and manual deserialization before the delegation CPI.
    #[account(mut, del)]
    pub arena: UncheckedAccount<'info>,
}

pub fn handle_start_and_delegate(ctx: Context<StartAndDelegate>, room_id: u64) -> Result<()> {
    let room_id_bytes = room_id.to_le_bytes();
    let (expected_pda, _) =
        Pubkey::find_program_address(&[ARENA_SEED, room_id_bytes.as_ref()], &crate::ID);
    require_keys_eq!(ctx.accounts.arena.key(), expected_pda, DealtError::InvalidArenaAccount);

    {
        require_keys_eq!(*ctx.accounts.arena.owner, crate::ID, DealtError::InvalidArenaAccount);
        let mut data = ctx.accounts.arena.try_borrow_mut_data()?;
        let mut arena = Arena::try_deserialize(&mut &data[..])
            .map_err(|_| error!(DealtError::InvalidArenaAccount))?;

        require!(arena.room_id == room_id, DealtError::InvalidArenaAccount);
        require!(arena.status == ArenaStatus::Lobby, DealtError::RoomNotInLobby);
        require!(arena.player_count >= MIN_PLAYERS, DealtError::NotEnoughPlayers);
        require_keys_eq!(ctx.accounts.payer.key(), arena.creator, DealtError::UnauthorizedSigner);

        // Every seated player's hand must already be on the private rollup, or the deal and
        // the buzzer could never reach it.
        let count = arena.player_count as usize;
        require!(ctx.remaining_accounts.len() == count, DealtError::MissingHandAccounts);
        for (idx, hand_info) in ctx.remaining_accounts.iter().enumerate() {
            let (hand_pda, _) = Pubkey::find_program_address(
                &[HAND_SEED, room_id_bytes.as_ref(), &(idx as u8).to_le_bytes()],
                &crate::ID,
            );
            require_keys_eq!(hand_info.key(), hand_pda, DealtError::InvalidHandAccount);
            require_keys_eq!(
                *hand_info.owner,
                ephemeral_rollups_sdk::id(),
                DealtError::InvalidHandAccount
            );
        }

        // Restart the stale-room clock now: time spent waiting for friends on Solana must not
        // let anyone abort the room the moment it reaches the rollup.
        arena.created_at = Clock::get()?.unix_timestamp;
        arena
            .try_serialize(&mut &mut data[..])
            .map_err(|_| error!(DealtError::InvalidArenaAccount))?;
    }

    ctx.accounts.delegate_arena(
        &ctx.accounts.payer,
        &[ARENA_SEED, room_id_bytes.as_ref()],
        DelegateConfig {
            validator: Some(PINNED_ER_VALIDATOR),
            ..Default::default()
        },
    )?;

    emit!(TableLocked {
        room_id,
        arena: ctx.accounts.arena.key(),
        validator: PINNED_ER_VALIDATOR,
    });

    Ok(())
}

#[event]
pub struct TableLocked {
    pub room_id: u64,
    pub arena: Pubkey,
    pub validator: Pubkey,
}
