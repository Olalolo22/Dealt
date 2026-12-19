use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

use crate::constants::{HAND_SEED, PINNED_ER_VALIDATOR};
use crate::errors::DealtError;
use crate::state::SealedHand;

/// Solana: move a player's hand onto the pinned private rollup. Sent in the same transaction
/// as `create_room` / `join_room`, so a hand is never left behind (and `start_and_delegate`
/// re-checks every hand before the table starts).
#[delegate]
#[derive(Accounts)]
#[instruction(room_id: u64, seat_index: u8)]
pub struct DelegateHand<'info> {
    /// The seat's own wallet.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// CHECK: Checked by PDA derivation and manual deserialization before the delegation CPI.
    /// Unchecked so Anchor does not re-serialize it after the delegation program takes it.
    #[account(mut, del)]
    pub hand: UncheckedAccount<'info>,
}

pub fn handle_delegate_hand(ctx: Context<DelegateHand>, room_id: u64, seat_index: u8) -> Result<()> {
    let room_id_bytes = room_id.to_le_bytes();
    let seat_index_bytes = seat_index.to_le_bytes();
    let (expected_pda, _) = Pubkey::find_program_address(
        &[HAND_SEED, room_id_bytes.as_ref(), seat_index_bytes.as_ref()],
        &crate::ID,
    );
    require_keys_eq!(ctx.accounts.hand.key(), expected_pda, DealtError::InvalidHandAccount);

    {
        require_keys_eq!(*ctx.accounts.hand.owner, crate::ID, DealtError::InvalidHandAccount);
        let data = ctx.accounts.hand.try_borrow_data()?;
        let hand = SealedHand::try_deserialize(&mut &data[..])
            .map_err(|_| error!(DealtError::InvalidHandAccount))?;
        require!(
            hand.room_id == room_id && hand.seat_index == seat_index,
            DealtError::InvalidHandAccount
        );
        require_keys_eq!(ctx.accounts.payer.key(), hand.wallet, DealtError::UnauthorizedSigner);
    }

    ctx.accounts.delegate_hand(
        &ctx.accounts.payer,
        &[HAND_SEED, room_id_bytes.as_ref(), seat_index_bytes.as_ref()],
        DelegateConfig {
            validator: Some(PINNED_ER_VALIDATOR),
            ..Default::default()
        },
    )?;

    emit!(HandDelegated {
        room_id,
        seat_index,
        hand: ctx.accounts.hand.key(),
    });

    Ok(())
}

#[event]
pub struct HandDelegated {
    pub room_id: u64,
    pub seat_index: u8,
    pub hand: Pubkey,
}
