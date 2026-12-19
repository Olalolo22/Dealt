/**
 * Checks the hand-written client (src/sdk) against the real program:
 *  1. every instruction's discriminator, account list and signer/writable flags match
 *     the IDL that Anchor generated from programs/dealt (idl/dealt.json);
 *  2. the account decoders read the exact bytes the Rust program serializes
 *     (fixtures written by `DEALT_WRITE_FIXTURES=1 cargo test write_client_fixtures`).
 *
 * Run: npm run test:codec
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  buildAbortStaleLobbyIx,
  buildAbortStaleRoomIx,
  buildBeginRoundIx,
  buildCancelRoomIx,
  buildClaimPayoutIx,
  buildCreateRoomIx,
  buildDealHandsIx,
  buildDelegateHandIx,
  buildFinishRoundIx,
  buildJoinRoomIx,
  buildPlayCardIx,
  buildStartAndDelegateIx,
  decodeArena,
  decodeSealedHand,
  decodeVault,
  DISCRIMINATORS,
  findArenaPda,
  findHandPda,
  findVaultPda,
} from "../src/sdk/codec";
import { cardDirection, cardLeverage, cardPnl } from "../src/sdk/cards";
import {
  ARENA_ACCOUNT_SIZE,
  HAND_ACCOUNT_SIZE,
  MARKET_FEEDS,
  VAULT_ACCOUNT_SIZE,
} from "../src/sdk/constants";

const here = __dirname;
const idl = JSON.parse(readFileSync(join(here, "../../idl/dealt.json"), "utf8"));
const fixture = (name: string) => new Uint8Array(readFileSync(join(here, "fixtures", name)));

let failures = 0;
let checks = 0;
function check(cond: boolean, msg: string) {
  checks++;
  if (!cond) {
    failures++;
    console.error("  FAIL", msg);
  }
}
const eqBytes = (a: Uint8Array | number[], b: Uint8Array | number[]) =>
  a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

// ── 1. Instructions vs IDL ──────────────────────────────────────────────────
const k = () => Keypair.generate().publicKey;
const roomId = 4503599627370501n;
const feed = MARKET_FEEDS.SOL.address;
const PLAYERS = 3;

const built: Record<string, { ix: TransactionInstruction; remaining: number }> = {
  create_room: {
    ix: buildCreateRoomIx({
      creator: k(), roomId, entryFeeLamports: 1n, durationSecs: 60, maxPlayers: 2, priceFeed: feed, sessionKey: k(),
    }),
    remaining: 0,
  },
  join_room: { ix: buildJoinRoomIx({ player: k(), roomId, sessionKey: k(), seatIndex: 1 }), remaining: 0 },
  delegate_hand: { ix: buildDelegateHandIx({ payer: k(), roomId, seatIndex: 1 }), remaining: 0 },
  cancel_room: { ix: buildCancelRoomIx({ creator: k(), roomId }), remaining: 0 },
  start_and_delegate: { ix: buildStartAndDelegateIx({ payer: k(), roomId, playerCount: PLAYERS }), remaining: PLAYERS },
  deal_hands: {
    ix: buildDealHandsIx({ payer: k(), roomId, playerCount: PLAYERS, clientSeed: new Uint8Array(32) }),
    remaining: PLAYERS * 2,
  },
  begin_round: { ix: buildBeginRoundIx({ signer: k(), roomId, priceFeed: feed }), remaining: 0 },
  play_card: { ix: buildPlayCardIx({ signer: k(), roomId, seatIndex: 1, slot: 3, priceFeed: feed }), remaining: 0 },
  finish_round: { ix: buildFinishRoundIx({ payer: k(), roomId, priceFeed: feed, playerCount: PLAYERS }), remaining: PLAYERS },
  abort_stale_room: { ix: buildAbortStaleRoomIx({ payer: k(), roomId }), remaining: 0 },
  abort_stale_lobby: { ix: buildAbortStaleLobbyIx({ signer: k(), roomId }), remaining: 0 },
  claim_payout: { ix: buildClaimPayoutIx({ payer: k(), roomId, seatIndex: 1, recipient: k() }), remaining: 0 },
};

const argSize = (t: unknown): number => {
  if (t === "u64" || t === "i64") return 8;
  if (t === "u8") return 1;
  if (t === "pubkey") return 32;
  if (typeof t === "object" && t && "array" in (t as object)) {
    const [inner, n] = (t as { array: [unknown, number] }).array;
    return argSize(inner) * n;
  }
  throw new Error(`unknown arg type ${JSON.stringify(t)}`);
};

for (const ixDef of idl.instructions) {
  if (ixDef.name === "callback_deal_hands" || ixDef.name === "process_undelegation") continue;
  const b = built[ixDef.name];
  check(!!b, `${ixDef.name}: no client builder`);
  if (!b) continue;
  const { ix, remaining } = b;
  check(eqBytes(ix.data.subarray(0, 8), ixDef.discriminator), `${ixDef.name}: discriminator`);
  const expectedLen = 8 + ixDef.args.reduce((s: number, a: { type: unknown }) => s + argSize(a.type), 0);
  check(ix.data.length === expectedLen, `${ixDef.name}: data length ${ix.data.length} != ${expectedLen}`);
  check(
    ix.keys.length === ixDef.accounts.length + remaining,
    `${ixDef.name}: ${ix.keys.length} accounts != ${ixDef.accounts.length} + ${remaining} remaining`
  );
  ixDef.accounts.forEach((a: { name: string; writable?: boolean; signer?: boolean; address?: string }, i: number) => {
    const key = ix.keys[i];
    if (!key) return;
    check(key.isWritable === !!a.writable, `${ixDef.name}.${a.name}: writable`);
    check(key.isSigner === !!a.signer, `${ixDef.name}.${a.name}: signer`);
    if (a.address) check(key.pubkey.toBase58() === a.address, `${ixDef.name}.${a.name}: address`);
  });
}

// PDAs the program derives itself
{
  const [arena] = findArenaPda(roomId);
  const [vault] = findVaultPda(roomId);
  const [hand0] = findHandPda(roomId, 0);
  check(built.create_room.ix.keys[1].pubkey.equals(vault), "create_room: vault PDA");
  check(built.create_room.ix.keys[2].pubkey.equals(arena), "create_room: arena PDA");
  check(built.create_room.ix.keys[3].pubkey.equals(hand0), "create_room: hand 0 PDA");
  const identity = PublicKey.findProgramAddressSync([Buffer.from("identity")], new PublicKey(idl.address))[0];
  check(built.deal_hands.ix.keys[6].pubkey.equals(identity), "deal_hands: program identity PDA");
}

// Account discriminators
for (const acc of idl.accounts) {
  const mine = (DISCRIMINATORS as Record<string, Uint8Array>)[`account_${acc.name}`];
  check(!!mine && eqBytes(mine, acc.discriminator), `account ${acc.name}: discriminator`);
}

// ── 2. Decoders vs Rust-serialized bytes ────────────────────────────────────
const arenaBytes = fixture("arena.bin");
const handBytes = fixture("hand.bin");
const vaultBytes = fixture("vault.bin");
check(arenaBytes.length === ARENA_ACCOUNT_SIZE, "arena size constant");
check(handBytes.length === HAND_ACCOUNT_SIZE, "hand size constant");
check(vaultBytes.length === VAULT_ACCOUNT_SIZE, "vault size constant");

const deal = readFileSync(join(here, "fixtures", "deal.txt"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l) as number[]);

const key = (b: number) => new PublicKey(new Uint8Array(32).fill(b));
const arena = decodeArena(arenaBytes);
check(arena.roomId === roomId, "arena.roomId");
check(arena.creator.equals(key(1)), "arena.creator");
check(arena.priceFeed.equals(feed), "arena.priceFeed");
check(arena.entryFee === 10_000_000n && arena.durationSecs === 60n && arena.maxPlayers === 2, "arena config");
check(arena.status === "Finished", `arena.status ${arena.status}`);
check(arena.dealRequestedAt === 1_800_000_005n && arena.endsAt === 1_800_000_070n, "arena times");
check(arena.startPrice === 7_000_000_000n && arena.lastPrice === 7_050_000_000n, "arena prices");
check(arena.playerCount === 2 && arena.winnerIndex === 0 && arena.winnerMask === 1, "arena winners");
check(arena.bump === 251, "arena.bump");
const [p0, p1] = arena.players;
check(p0.wallet.equals(key(1)) && p0.sessionKey.equals(key(2)), "seat0 keys");
check(p0.realizedPnl === 123_456n && p0.plays === 3 && p0.lastPlayTs === 1_800_000_050n, "seat0 score");
check(eqBytes(p0.hand, deal[0]) && p0.usedMask === 0b10101, "seat0 revealed hand");
check(p0.finalCard === 6 && p0.finalEntryPrice === 7_012_345_678n, "seat0 final card");
check(p1.realizedPnl === -98_765n && p1.finalCard === 255 && eqBytes(p1.hand, deal[1]), "seat1");

const hand = decodeSealedHand(handBytes)!;
check(!!hand, "hand decodes");
check(hand.roomId === roomId && hand.seatIndex === 1, "hand ids");
check(hand.wallet.equals(key(3)) && hand.sessionKey.equals(key(4)), "hand keys");
check(eqBytes(hand.hand, deal[1]) && hand.dealt && hand.usedMask === 0b10, "hand cards");
check(hand.activeCard === 3 && hand.activeSlot === 1 && hand.entryPrice === 7_020_000_000n, "hand open card");
check(hand.sealed && hand.bump === 250, "hand sealed/bump");

const vault = decodeVault(vaultBytes);
check(vault.roomId === roomId && vault.totalPot === 20_000_000n && vault.claimedMask === 1 && vault.bump === 249, "vault");

// ── 3. Card maths matches cards.rs ──────────────────────────────────────────
check(cardLeverage(6) === 50 && cardDirection(5) === -1 && cardDirection(2) === 1, "card encoding");
check(cardPnl(0, 10_000_000_000n, 10_050_000_000n) === 25_000n, "long 5x on +0.5%");
check(cardPnl(6, 10_000_000_000n, 10_050_000_000n) === 250_000n, "long 50x on +0.5%");
check(cardPnl(5, 10_000_000_000n, 9_980_000_000n) === 50_000n, "short 25x on -0.2%");
for (const h of deal) {
  check(h.some((c) => cardDirection(c) === 1) && h.some((c) => cardDirection(c) === -1), "every hand has a long and a short");
}

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
