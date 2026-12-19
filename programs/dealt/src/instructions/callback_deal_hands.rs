use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::vrf_callback;

use crate::cards::deal_hand;
use crate::constants::{ARENA_SEED, HAND_SEED};
use crate::errors::DealtError;
use crate::state::{Arena, ArenaStatus, SealedHand};

/// Rollup, called only by MagicBlock VRF: writes every player's hand from one random value.
/// `#[vrf_callback]` adds the signer check that proves the VRF program sent this.
///
/// remaining_accounts: [hand_0 .. hand_{n-1}] in seat order (as requested in `deal_hands`).
#[vrf_callback]
#[derive(Accounts)]
pub struct CallbackDealHands<'info> {
    #[account(mut)]
    pub arena: Account<'info, Arena>,
}

pub fn handle_callback_deal_hands<'info>(
    ctx: Context<'info, CallbackDealHands<'info>>,
    randomness: [u8; 32],
) -> Result<()> {
    let arena = &mut ctx.accounts.arena;
    let room_id = arena.room_id;
    let room_id_bytes = room_id.to_le_bytes();

    let (arena_pda, _) = Pubkey::find_program_address(&[ARENA_SEED, room_id_bytes.as_ref()], &crate::ID);
    require_keys_eq!(arena.key(), arena_pda, DealtError::InvalidArenaAccount);
    require!(arena.status == ArenaStatus::Dealing, DealtError::RoomNotDealing);

    let count = arena.player_count as usize;
    require!(
        ctx.remaining_accounts.len() == count,
        DealtError::MissingHandAccounts
    );

    for idx in 0..count {
        let hand_info = &ctx.remaining_accounts[idx];
        let (hand_pda, _) = Pubkey::find_program_address(
            &[HAND_SEED, room_id_bytes.as_ref(), &(idx as u8).to_le_bytes()],
            &crate::ID,
        );
        require_keys_eq!(hand_info.key(), hand_pda, DealtError::InvalidHandAccount);
        require_keys_eq!(*hand_info.owner, crate::ID, DealtError::InvalidHandAccount);

        let mut hand = {
            let data = hand_info.try_borrow_data()?;
            SealedHand::try_deserialize(&mut &data[..])
                .map_err(|_| error!(DealtError::InvalidHandAccount))?
        };
        require!(
            hand.room_id == room_id && hand.seat_index as usize == idx && hand.sealed,
            DealtError::InvalidHandAccount
        );

        hand.hand = deal_hand(&randomness, idx as u8);
        hand.dealt = true;

        let mut data = hand_info.try_borrow_mut_data()?;
        hand.try_serialize(&mut &mut data[..])
            .map_err(|_| error!(DealtError::InvalidHandAccount))?;
    }

    arena.status = ArenaStatus::Dealt;

    // Public: that the table was dealt. Private: what anyone was dealt.
    emit!(HandsDealt {
        room_id,
        players: count as u8,
    });

    Ok(())
}

#[event]
pub struct HandsDealt {
    pub room_id: u64,
    pub players: u8,
}
