use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;
use anchor_lang::Discriminator;
use ephemeral_rollups_sdk::access_control::instructions::CreateEphemeralPermissionCpi;
use ephemeral_rollups_sdk::access_control::structs::{
    EphemeralMembersArgs, Member, PERMISSION_SEED, TX_BALANCES_FLAG, TX_LOGS_FLAG, TX_MESSAGE_FLAG,
};
use ephemeral_rollups_sdk::anchor::vrf;
use ephemeral_rollups_sdk::consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID};
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_scoped_randomness_ix, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;

use crate::constants::{ARENA_SEED, HAND_SEED, MIN_PLAYERS};
use crate::errors::DealtError;
use crate::state::{Arena, ArenaStatus, SealedHand};

/// Rollup: seal every hand, then ask MagicBlock VRF for one random value that deals the
/// whole table. The VRF program answers by calling `callback_deal_hands`.
///
/// remaining_accounts: [hand_0 .. hand_{n-1}, permission_0 .. permission_{n-1}], seat order.
#[vrf]
#[derive(Accounts)]
#[instruction(room_id: u64)]
pub struct DealHands<'info> {
    /// Any seated player's wallet or session key.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [ARENA_SEED, &room_id.to_le_bytes()],
        bump = arena.bump,
    )]
    pub arena: Account<'info, Arena>,

    /// CHECK: MagicBlock VRF oracle queue (the ephemeral queue on the rollup).
    #[account(mut)]
    pub oracle_queue: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Permission Program
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,

    /// CHECK: Ephemeral rent vault, checked by the magic program
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,

    /// CHECK: MagicBlock Magic Program
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

pub fn handle_deal_hands<'info>(
    ctx: Context<'info, DealHands<'info>>,
    room_id: u64,
    client_seed: [u8; 32],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let count = {
        let arena = &ctx.accounts.arena;
        require!(arena.status == ArenaStatus::Lobby, DealtError::RoomNotInLobby);
        require!(arena.player_count >= MIN_PLAYERS, DealtError::NotEnoughPlayers);
        require!(
            arena.seat_of(&ctx.accounts.payer.key()).is_some(),
            DealtError::UnauthorizedSigner
        );
        arena.player_count as usize
    };
    require!(
        ctx.remaining_accounts.len() == count * 2,
        DealtError::MissingHandAccounts
    );

    let room_id_bytes = room_id.to_le_bytes();
    let flags = TX_LOGS_FLAG | TX_MESSAGE_FLAG | TX_BALANCES_FLAG;
    let mut callback_accounts = Vec::with_capacity(count + 1);
    callback_accounts.push(SerializableAccountMeta {
        pubkey: ctx.accounts.arena.key(),
        is_signer: false,
        is_writable: true,
    });

    for idx in 0..count {
        let hand_info = &ctx.remaining_accounts[idx];
        let permission_info = &ctx.remaining_accounts[count + idx];
        let idx_bytes = (idx as u8).to_le_bytes();

        let (hand_pda, hand_bump) = Pubkey::find_program_address(
            &[HAND_SEED, room_id_bytes.as_ref(), idx_bytes.as_ref()],
            &crate::ID,
        );
        require_keys_eq!(hand_info.key(), hand_pda, DealtError::InvalidHandAccount);
        require_keys_eq!(*hand_info.owner, crate::ID, DealtError::InvalidHandAccount);
        let (permission_pda, _) = Pubkey::find_program_address(
            &[PERMISSION_SEED, hand_pda.as_ref()],
            &PERMISSION_PROGRAM_ID,
        );
        require_keys_eq!(
            permission_info.key(),
            permission_pda,
            DealtError::InvalidPermissionAccount
        );

        let mut hand = {
            let data = hand_info.try_borrow_data()?;
            SealedHand::try_deserialize(&mut &data[..])
                .map_err(|_| error!(DealtError::InvalidHandAccount))?
        };
        require!(
            hand.room_id == room_id && hand.seat_index as usize == idx,
            DealtError::InvalidHandAccount
        );

        // Seal before any card is written: from here on, only this player's wallet and
        // session key can read the hand on the private rollup.
        if !hand.sealed {
            if permission_info.lamports() == 0 {
                let bump = [hand_bump];
                let signer_seeds: [&[u8]; 4] = [
                    HAND_SEED,
                    room_id_bytes.as_ref(),
                    idx_bytes.as_ref(),
                    bump.as_ref(),
                ];
                CreateEphemeralPermissionCpi {
                    payer: hand_info.clone(),
                    permissioned_account: hand_info.clone(),
                    permission: permission_info.clone(),
                    vault: ctx.accounts.ephemeral_vault.to_account_info(),
                    magic_program: ctx.accounts.magic_program.to_account_info(),
                    permission_program: ctx.accounts.permission_program.to_account_info(),
                    args: EphemeralMembersArgs {
                        is_private: true,
                        members: vec![
                            Member {
                                flags,
                                pubkey: hand.wallet,
                            },
                            Member {
                                flags,
                                pubkey: hand.session_key,
                            },
                        ],
                    },
                }
                .invoke_signed(&[&signer_seeds])?;
            }
            hand.sealed = true;
            let mut data = hand_info.try_borrow_mut_data()?;
            hand.try_serialize(&mut &mut data[..])
                .map_err(|_| error!(DealtError::InvalidHandAccount))?;
        }

        callback_accounts.push(SerializableAccountMeta {
            pubkey: hand_pda,
            is_signer: false,
            is_writable: true,
        });
    }

    {
        let arena = &mut ctx.accounts.arena;
        arena.status = ArenaStatus::Dealing;
        arena.deal_requested_at = now;
    }

    let caller_seed = hashv(&[
        b"dealt:seed",
        room_id_bytes.as_ref(),
        &now.to_le_bytes(),
        client_seed.as_ref(),
    ])
    .to_bytes();

    let ix = create_request_scoped_randomness_ix(RequestRandomnessParams {
        payer: ctx.accounts.payer.key(),
        oracle_queue: ctx.accounts.oracle_queue.key(),
        callback_program_id: crate::ID,
        callback_discriminator: crate::instruction::CallbackDealHands::DISCRIMINATOR.to_vec(),
        caller_seed,
        accounts_metas: Some(callback_accounts),
        ..Default::default()
    });
    ctx.accounts
        .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;

    emit!(DealRequested {
        room_id,
        requested_at: now,
    });

    Ok(())
}

#[event]
pub struct DealRequested {
    pub room_id: u64,
    pub requested_at: i64,
}
