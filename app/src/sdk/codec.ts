import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ARENA_ACCOUNT_SIZE,
  ARENA_SEED,
  DEALT_PROGRAM_ID,
  DELEGATE_BUFFER_TAG,
  DELEGATION_METADATA_TAG,
  DELEGATION_PROGRAM_ID,
  DELEGATION_RECORD_TAG,
  EPHEMERAL_VAULT_ID,
  HAND_ACCOUNT_SIZE,
  HAND_SEED,
  HAND_SIZE,
  IDENTITY_SEED,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  MAX_PLAYERS,
  PERMISSION_PROGRAM_ID,
  PERMISSION_SEED,
  SLOT_HASHES_SYSVAR,
  VAULT_ACCOUNT_SIZE,
  VAULT_SEED,
  VRF_EPHEMERAL_QUEUE,
  VRF_PROGRAM_ID,
} from "./constants";
import { cardPnl } from "./cards";

// Anchor 8-byte discriminators, copied from the program's generated IDL
// (checked against it by scripts/test-codec.ts).
export const DISCRIMINATORS = {
  create_room: new Uint8Array([130, 166, 32, 2, 247, 120, 178, 53]),
  join_room: new Uint8Array([95, 232, 188, 81, 124, 130, 78, 139]),
  delegate_hand: new Uint8Array([67, 78, 31, 57, 218, 26, 110, 74]),
  cancel_room: new Uint8Array([91, 107, 215, 178, 200, 224, 241, 237]),
  start_and_delegate: new Uint8Array([139, 194, 95, 32, 34, 32, 178, 251]),
  deal_hands: new Uint8Array([85, 87, 91, 206, 106, 144, 254, 9]),
  begin_round: new Uint8Array([209, 88, 27, 188, 15, 243, 202, 186]),
  play_card: new Uint8Array([63, 150, 161, 24, 68, 231, 108, 9]),
  finish_round: new Uint8Array([23, 104, 163, 186, 110, 225, 11, 242]),
  abort_stale_room: new Uint8Array([48, 114, 196, 20, 83, 157, 76, 137]),
  abort_stale_lobby: new Uint8Array([47, 115, 74, 102, 217, 105, 230, 93]),
  claim_payout: new Uint8Array([127, 240, 132, 62, 227, 198, 146, 133]),
  account_Vault: new Uint8Array([211, 8, 232, 43, 2, 152, 117, 119]),
  account_Arena: new Uint8Array([243, 215, 44, 44, 231, 211, 232, 168]),
  account_SealedHand: new Uint8Array([73, 27, 126, 81, 176, 254, 78, 79]),
} as const;

export const PRICE_UPDATE_V2_DISCRIMINATOR = new Uint8Array([
  0xea, 0xa1, 0x0e, 0x24, 0xac, 0xef, 0x0f, 0xe8,
]);

export type ArenaStatus =
  | "Lobby"
  | "Dealing"
  | "Dealt"
  | "Live"
  | "Finished"
  | "Aborted";

const STATUSES: ArenaStatus[] = ["Lobby", "Dealing", "Dealt", "Live", "Finished", "Aborted"];

export interface VaultAccount {
  roomId: bigint;
  creator: PublicKey;
  entryFee: bigint;
  totalPot: bigint;
  claimed: boolean;
  cancelled: boolean;
  claimedMask: number;
  bump: number;
}

/** A seat on the public scoreboard. `hand` and the final card fill in at the buzzer. */
export interface PlayerSeat {
  wallet: PublicKey;
  sessionKey: PublicKey;
  realizedPnl: bigint;
  plays: number;
  lastPlayTs: bigint;
  hand: number[];
  usedMask: number;
  finalCard: number;
  finalEntryPrice: bigint;
}

export interface ArenaAccount {
  roomId: bigint;
  creator: PublicKey;
  priceFeed: PublicKey;
  entryFee: bigint;
  durationSecs: bigint;
  maxPlayers: number;
  status: ArenaStatus;
  createdAt: bigint;
  dealRequestedAt: bigint;
  startedAt: bigint;
  endsAt: bigint;
  startPrice: bigint;
  lastPrice: bigint;
  playerCount: number;
  winnerIndex: number;
  winnerMask: number;
  players: PlayerSeat[];
  bump: number;
}

/** A player's private hand (readable only by its own wallet / session key on the TEE). */
export interface SealedHand {
  roomId: bigint;
  seatIndex: number;
  wallet: PublicKey;
  sessionKey: PublicKey;
  hand: number[];
  dealt: boolean;
  usedMask: number;
  activeCard: number;
  activeSlot: number;
  entryPrice: bigint;
  sealed: boolean;
  bump: number;
}

export interface OracleTick {
  rawPrice: bigint;
  priceUsd: number;
  publishTime: number;
  postedSlot: bigint;
}

// ─── Binary helpers (browser-safe) ──────────────────────────────────────────

export function u64ToLeBytes(value: bigint | number): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function hasDiscriminator(raw: Uint8Array, disc: Uint8Array): boolean {
  if (raw.length < 8) return false;
  for (let i = 0; i < 8; i++) if (raw[i] !== disc[i]) return false;
  return true;
}

class Reader {
  o = 0;
  view: DataView;
  constructor(public raw: Uint8Array, start = 8) {
    this.view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    this.o = start;
  }
  u8() {
    return this.raw[this.o++];
  }
  bool() {
    return this.raw[this.o++] === 1;
  }
  u64() {
    const v = this.view.getBigUint64(this.o, true);
    this.o += 8;
    return v;
  }
  i64() {
    const v = this.view.getBigInt64(this.o, true);
    this.o += 8;
    return v;
  }
  key() {
    const k = new PublicKey(this.raw.subarray(this.o, this.o + 32));
    this.o += 32;
    return k;
  }
  bytes(n: number) {
    const b = Array.from(this.raw.subarray(this.o, this.o + n));
    this.o += n;
    return b;
  }
}

// ─── PDA derivations ─────────────────────────────────────────────────────────

export function findVaultPda(
  roomId: bigint | number,
  programId = DEALT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([VAULT_SEED, u64ToLeBytes(roomId)], programId);
}

export function findArenaPda(
  roomId: bigint | number,
  programId = DEALT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([ARENA_SEED, u64ToLeBytes(roomId)], programId);
}

export function findHandPda(
  roomId: bigint | number,
  seatIndex: number,
  programId = DEALT_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [HAND_SEED, u64ToLeBytes(roomId), Uint8Array.of(seatIndex & 0xff)],
    programId
  );
}

export function findHandPdas(
  roomId: bigint | number,
  playerCount: number,
  programId = DEALT_PROGRAM_ID
): PublicKey[] {
  return Array.from({ length: playerCount }, (_, i) => findHandPda(roomId, i, programId)[0]);
}

export function findPermissionPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [PERMISSION_SEED, account.toBytes()],
    PERMISSION_PROGRAM_ID
  )[0];
}

/** The program's own VRF identity PDA (seeds ["identity"]), signed for in deal_hands. */
export function findProgramIdentityPda(programId = DEALT_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([IDENTITY_SEED], programId)[0];
}

export function findDelegationPdas(account: PublicKey, programId = DEALT_PROGRAM_ID) {
  const [buffer] = PublicKey.findProgramAddressSync(
    [DELEGATE_BUFFER_TAG, account.toBytes()],
    programId
  );
  const [delegationRecord] = PublicKey.findProgramAddressSync(
    [DELEGATION_RECORD_TAG, account.toBytes()],
    DELEGATION_PROGRAM_ID
  );
  const [delegationMetadata] = PublicKey.findProgramAddressSync(
    [DELEGATION_METADATA_TAG, account.toBytes()],
    DELEGATION_PROGRAM_ID
  );
  return { buffer, delegationRecord, delegationMetadata };
}

// ─── Account decoders (byte-exact with programs/dealt/src/state.rs) ──────────

export function decodeVault(raw: Uint8Array): VaultAccount {
  if (raw.length < VAULT_ACCOUNT_SIZE || !hasDiscriminator(raw, DISCRIMINATORS.account_Vault)) {
    throw new Error("Invalid Vault account data");
  }
  const r = new Reader(raw);
  return {
    roomId: r.u64(),
    creator: r.key(),
    entryFee: r.u64(),
    totalPot: r.u64(),
    claimed: r.bool(),
    cancelled: r.bool(),
    claimedMask: r.u8(),
    bump: r.u8(),
  };
}

export function decodeArena(raw: Uint8Array): ArenaAccount {
  if (raw.length < ARENA_ACCOUNT_SIZE || !hasDiscriminator(raw, DISCRIMINATORS.account_Arena)) {
    throw new Error("Invalid Arena account data");
  }
  const r = new Reader(raw);
  const roomId = r.u64();
  const creator = r.key();
  const priceFeed = r.key();
  const entryFee = r.u64();
  const durationSecs = r.i64();
  const maxPlayers = r.u8();
  const status = STATUSES[r.u8()] ?? "Aborted";
  const createdAt = r.i64();
  const dealRequestedAt = r.i64();
  const startedAt = r.i64();
  const endsAt = r.i64();
  const startPrice = r.i64();
  const lastPrice = r.i64();
  const playerCount = r.u8();
  const winnerIndex = r.u8();
  const winnerMask = r.u8();
  const players: PlayerSeat[] = [];
  for (let i = 0; i < MAX_PLAYERS; i++) {
    const seat: PlayerSeat = {
      wallet: r.key(),
      sessionKey: r.key(),
      realizedPnl: r.i64(),
      plays: r.u8(),
      lastPlayTs: r.i64(),
      hand: r.bytes(HAND_SIZE),
      usedMask: r.u8(),
      finalCard: r.u8(),
      finalEntryPrice: r.i64(),
    };
    if (i < playerCount) players.push(seat);
  }
  const bump = r.u8();
  return {
    roomId,
    creator,
    priceFeed,
    entryFee,
    durationSecs,
    maxPlayers,
    status,
    createdAt,
    dealRequestedAt,
    startedAt,
    endsAt,
    startPrice,
    lastPrice,
    playerCount,
    winnerIndex,
    winnerMask,
    players,
    bump,
  };
}

export function decodeSealedHand(raw: Uint8Array): SealedHand | null {
  if (raw.length < HAND_ACCOUNT_SIZE || !hasDiscriminator(raw, DISCRIMINATORS.account_SealedHand)) {
    return null;
  }
  const r = new Reader(raw);
  return {
    roomId: r.u64(),
    seatIndex: r.u8(),
    wallet: r.key(),
    sessionKey: r.key(),
    hand: r.bytes(HAND_SIZE),
    dealt: r.bool(),
    usedMask: r.u8(),
    activeCard: r.u8(),
    activeSlot: r.u8(),
    entryPrice: r.i64(),
    sealed: r.bool(),
    bump: r.u8(),
  };
}

export function decodeOracleTick(raw: Uint8Array): OracleTick {
  if (raw.length < 134 || !hasDiscriminator(raw, PRICE_UPDATE_V2_DISCRIMINATOR)) {
    throw new Error("Invalid MagicBlock Pyth Lazer PriceUpdateV2 account");
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const rawPrice = view.getBigInt64(73, true);
  const exp = view.getInt32(89, true);
  const publishTime = Number(view.getBigInt64(93, true));
  const postedSlot = view.getBigUint64(125, true);
  const absExp = Math.abs(exp || 8);
  const priceUsd = Number(rawPrice) / Math.pow(10, absExp);
  return { rawPrice, priceUsd, publishTime, postedSlot };
}

// ─── Score & payout helpers ─────────────────────────────────────────────────

/** Banked score plus the open card marked to the live price. */
export function liveScore(
  realizedPnl: bigint,
  activeCard: number,
  entryPrice: bigint,
  livePrice: bigint
): bigint {
  return realizedPnl + cardPnl(activeCard, entryPrice, livePrice);
}

/** Formats 1e-6 score units as a percentage (10_000 => "+1.00%"). */
export function formatPnlPct(pnlMicro: bigint): string {
  const pct = Number(pnlMicro) / 10_000;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

export function getWinningSeatIndices(arena: ArenaAccount): number[] {
  const winners: number[] = [];
  for (let i = 0; i < arena.playerCount; i++) {
    if ((arena.winnerMask & (1 << i)) !== 0) winners.push(i);
  }
  return winners;
}

export function isSeatClaimed(vault: VaultAccount, seatIndex: number): boolean {
  return (vault.claimedMask & (1 << seatIndex)) !== 0;
}

// ─── Instruction builders (account order from the program's IDL) ─────────────

const ro = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const rw = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: PublicKey, writable: boolean) => ({
  pubkey,
  isSigner: true,
  isWritable: writable,
});

export function buildCreateRoomIx(params: {
  creator: PublicKey;
  roomId: bigint;
  entryFeeLamports: bigint;
  durationSecs: number;
  maxPlayers: number;
  priceFeed: PublicKey;
  sessionKey: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [vault] = findVaultPda(params.roomId, programId);
  const [arena] = findArenaPda(params.roomId, programId);
  const [hand] = findHandPda(params.roomId, 0, programId);

  const args = new Uint8Array(8 + 8 + 8 + 1 + 32 + 32);
  const view = new DataView(args.buffer);
  view.setBigUint64(0, params.roomId, true);
  view.setBigUint64(8, params.entryFeeLamports, true);
  view.setBigInt64(16, BigInt(params.durationSecs), true);
  view.setUint8(24, params.maxPlayers);
  args.set(params.priceFeed.toBytes(), 25);
  args.set(params.sessionKey.toBytes(), 57);

  return new TransactionInstruction({
    programId,
    keys: [
      signer(params.creator, true),
      rw(vault),
      rw(arena),
      rw(hand),
      ro(SystemProgram.programId),
    ],
    data: Buffer.from(concatBytes(DISCRIMINATORS.create_room, args)),
  });
}

export function buildJoinRoomIx(params: {
  player: PublicKey;
  roomId: bigint;
  sessionKey: PublicKey;
  /** The next free seat (= current player count). */
  seatIndex: number;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [vault] = findVaultPda(params.roomId, programId);
  const [arena] = findArenaPda(params.roomId, programId);
  const [hand] = findHandPda(params.roomId, params.seatIndex, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.player, true), rw(vault), rw(arena), rw(hand), ro(SystemProgram.programId)],
    data: Buffer.from(
      concatBytes(
        DISCRIMINATORS.join_room,
        u64ToLeBytes(params.roomId),
        params.sessionKey.toBytes(),
        Uint8Array.of(params.seatIndex & 0xff)
      )
    ),
  });
}

/** Moves a player's hand onto the private rollup. Send with create/join. */
export function buildDelegateHandIx(params: {
  payer: PublicKey;
  roomId: bigint;
  seatIndex: number;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [hand] = findHandPda(params.roomId, params.seatIndex, programId);
  const { buffer, delegationRecord, delegationMetadata } = findDelegationPdas(hand, programId);
  return new TransactionInstruction({
    programId,
    keys: [
      signer(params.payer, true),
      rw(buffer),
      rw(delegationRecord),
      rw(delegationMetadata),
      rw(hand),
      ro(programId),
      ro(DELEGATION_PROGRAM_ID),
      ro(SystemProgram.programId),
    ],
    data: Buffer.from(
      concatBytes(
        DISCRIMINATORS.delegate_hand,
        u64ToLeBytes(params.roomId),
        Uint8Array.of(params.seatIndex & 0xff)
      )
    ),
  });
}

export function buildCancelRoomIx(params: {
  creator: PublicKey;
  roomId: bigint;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [vault] = findVaultPda(params.roomId, programId);
  const [arena] = findArenaPda(params.roomId, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.creator, true), rw(vault), rw(arena)],
    data: Buffer.from(concatBytes(DISCRIMINATORS.cancel_room, u64ToLeBytes(params.roomId))),
  });
}

export function buildStartAndDelegateIx(params: {
  payer: PublicKey;
  roomId: bigint;
  /** Every hand PDA is passed so the program can check each one is already delegated. */
  playerCount: number;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  const hands = findHandPdas(params.roomId, params.playerCount, programId);
  const { buffer, delegationRecord, delegationMetadata } = findDelegationPdas(arena, programId);
  return new TransactionInstruction({
    programId,
    keys: [
      signer(params.payer, true),
      rw(buffer),
      rw(delegationRecord),
      rw(delegationMetadata),
      rw(arena),
      ro(programId),
      ro(DELEGATION_PROGRAM_ID),
      ro(SystemProgram.programId),
      ...hands.map(ro),
    ],
    data: Buffer.from(
      concatBytes(DISCRIMINATORS.start_and_delegate, u64ToLeBytes(params.roomId))
    ),
  });
}

/** Rollup: seal every hand and ask MagicBlock VRF for the deal. */
export function buildDealHandsIx(params: {
  payer: PublicKey;
  roomId: bigint;
  playerCount: number;
  clientSeed: Uint8Array;
  oracleQueue?: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  const hands = findHandPdas(params.roomId, params.playerCount, programId);
  const permissions = hands.map(findPermissionPda);
  const seed = new Uint8Array(32);
  seed.set(params.clientSeed.subarray(0, 32));
  return new TransactionInstruction({
    programId,
    keys: [
      signer(params.payer, true),
      rw(arena),
      rw(params.oracleQueue ?? VRF_EPHEMERAL_QUEUE),
      ro(PERMISSION_PROGRAM_ID),
      rw(EPHEMERAL_VAULT_ID),
      ro(MAGIC_PROGRAM_ID),
      ro(findProgramIdentityPda(programId)),
      ro(VRF_PROGRAM_ID),
      ro(SLOT_HASHES_SYSVAR),
      ro(SystemProgram.programId),
      ...hands.map(rw),
      ...permissions.map(rw),
    ],
    data: Buffer.from(
      concatBytes(DISCRIMINATORS.deal_hands, u64ToLeBytes(params.roomId), seed)
    ),
  });
}

export function buildBeginRoundIx(params: {
  signer: PublicKey;
  roomId: bigint;
  priceFeed: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.signer, false), rw(arena), ro(params.priceFeed)],
    data: Buffer.from(concatBytes(DISCRIMINATORS.begin_round, u64ToLeBytes(params.roomId))),
  });
}

/** Rollup: play the card in `slot` (0-4), or FOLD_SLOT (255) to go flat. */
export function buildPlayCardIx(params: {
  signer: PublicKey;
  roomId: bigint;
  seatIndex: number;
  slot: number;
  priceFeed: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  const [hand] = findHandPda(params.roomId, params.seatIndex, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.signer, false), rw(arena), rw(hand), ro(params.priceFeed)],
    data: Buffer.from(
      concatBytes(
        DISCRIMINATORS.play_card,
        u64ToLeBytes(params.roomId),
        Uint8Array.of(params.slot & 0xff)
      )
    ),
  });
}

export function buildFinishRoundIx(params: {
  payer: PublicKey;
  roomId: bigint;
  priceFeed: PublicKey;
  playerCount: number;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  const hands = findHandPdas(params.roomId, params.playerCount, programId);
  return new TransactionInstruction({
    programId,
    keys: [
      signer(params.payer, true),
      rw(arena),
      ro(params.priceFeed),
      ro(MAGIC_PROGRAM_ID),
      rw(MAGIC_CONTEXT_ID),
      ...hands.map(rw),
    ],
    data: Buffer.from(concatBytes(DISCRIMINATORS.finish_round, u64ToLeBytes(params.roomId))),
  });
}

export function buildAbortStaleRoomIx(params: {
  payer: PublicKey;
  roomId: bigint;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.payer, true), rw(arena), ro(MAGIC_PROGRAM_ID), rw(MAGIC_CONTEXT_ID)],
    data: Buffer.from(
      concatBytes(DISCRIMINATORS.abort_stale_room, u64ToLeBytes(params.roomId))
    ),
  });
}

/** Solana: any seated player aborts a joined table the creator never started. */
export function buildAbortStaleLobbyIx(params: {
  signer: PublicKey;
  roomId: bigint;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [arena] = findArenaPda(params.roomId, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.signer, false), rw(arena)],
    data: Buffer.from(
      concatBytes(DISCRIMINATORS.abort_stale_lobby, u64ToLeBytes(params.roomId))
    ),
  });
}

export function buildClaimPayoutIx(params: {
  payer: PublicKey;
  roomId: bigint;
  seatIndex: number;
  recipient: PublicKey;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = params.programId ?? DEALT_PROGRAM_ID;
  const [vault] = findVaultPda(params.roomId, programId);
  const [arena] = findArenaPda(params.roomId, programId);
  return new TransactionInstruction({
    programId,
    keys: [signer(params.payer, true), rw(vault), ro(arena), rw(params.recipient)],
    data: Buffer.from(
      concatBytes(
        DISCRIMINATORS.claim_payout,
        u64ToLeBytes(params.roomId),
        Uint8Array.of(params.seatIndex & 0xff)
      )
    ),
  });
}
