import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { FOLD_SLOT, POS_FLAT, POS_LONG, POS_SHORT, PositionDir } from "@sdk/constants";
import { cardDirection, cardLeverage, isUsed } from "@sdk/cards";

/**
 * Practice bots: automated rival traders for solo demos and practice.
 *
 * Each bot is a real seat, the same as a human player:
 *   - its own L1 wallet, funded by the room creator (one wallet approval),
 *     which pays its own entry fee into the vault via join_room;
 *   - its own unfunded session key, which signs its card plays on the rollup
 *     and is the only key (with its wallet) that can read its sealed hand.
 * Nothing is faked: bot stakes sit in the vault, bot hands come from the same
 * VRF deal, and bot scores come from the same live oracle price. Bot keys live in this tab's sessionStorage, so the
 * creator's tab drives them and can sweep their SOL back afterwards.
 */

export type BotStyle = "momentum" | "contrarian" | "scalper";

export interface PracticeBot {
  wallet: Keypair;
  session: Keypair;
  style: BotStyle;
}

export const BOT_STYLE_LABEL: Record<BotStyle, string> = {
  momentum: "Momentum bot",
  contrarian: "Contrarian bot",
  scalper: "Scalper bot",
};

const STYLES: BotStyle[] = ["momentum", "contrarian", "scalper"];

/**
 * Sent on top of the stake. Joining and sealing a seat needs, at its peak: the private seat
 * account (~1.53M lamports rent), the delegation program's record and metadata accounts
 * (~1.4M each, returned when the round settles), a temporary buffer the size of the seat
 * (~1.53M, returned in the same step), the privacy rent, fees, and the wallet's own
 * rent-exempt minimum (~0.89M). Unspent SOL comes back when the bots are swept.
 */
export const BOT_FUND_BUFFER_LAMPORTS = 8_000_000n;
const TX_FEE_LAMPORTS = 5_000;

const storageKey = (roomId: string) => `dealt_bots_v1_${roomId}`;

interface StoredBot {
  w: number[];
  s: number[];
  style: BotStyle;
}

export function loadBots(roomId: string): PracticeBot[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(storageKey(roomId));
    if (!raw) return [];
    return (JSON.parse(raw) as StoredBot[]).map((b) => ({
      wallet: Keypair.fromSecretKey(Uint8Array.from(b.w)),
      session: Keypair.fromSecretKey(Uint8Array.from(b.s)),
      style: b.style,
    }));
  } catch {
    return [];
  }
}

export function saveBots(roomId: string, bots: PracticeBot[]) {
  if (typeof window === "undefined") return;
  const data: StoredBot[] = bots.map((b) => ({
    w: Array.from(b.wallet.secretKey),
    s: Array.from(b.session.secretKey),
    style: b.style,
  }));
  window.sessionStorage.setItem(storageKey(roomId), JSON.stringify(data));
}

/** New bots, cycling styles after the ones already seated so a room gets a mix. */
export function createBots(count: number, existing: PracticeBot[]): PracticeBot[] {
  return Array.from({ length: count }, (_, i) => ({
    wallet: Keypair.generate(),
    session: Keypair.generate(),
    style: STYLES[(existing.length + i) % STYLES.length],
  }));
}

/**
 * Tops each bot up to stake + buffer. `have` holds balances of bots that were funded
 * before (e.g. a seating attempt that failed), so their SOL is reused, not stranded.
 * Returns a transaction with no instructions when every bot already has enough.
 */
export function buildBotFundingTx(
  funder: PublicKey,
  bots: PracticeBot[],
  entryFeeLamports: bigint,
  have: Map<string, bigint> = new Map()
): Transaction {
  const target = entryFeeLamports + BOT_FUND_BUFFER_LAMPORTS;
  const tx = new Transaction();
  for (const b of bots) {
    const current = have.get(b.wallet.publicKey.toBase58()) ?? 0n;
    if (current >= target) continue;
    tx.add(
      SystemProgram.transfer({
        fromPubkey: funder,
        toPubkey: b.wallet.publicKey,
        lamports: Number(target - current),
      })
    );
  }
  return tx;
}

/** Sign an L1 transaction with a local keypair (bot) and poll until confirmed. */
export async function sendL1AsKeypair(
  conn: Connection,
  tx: Transaction,
  signer: Keypair
): Promise<string> {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = signer.publicKey;
  tx.sign(signer);
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error(`Bot transaction failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      return sig;
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  throw new Error(`Bot transaction not confirmed in time: ${sig}`);
}

/** Send everything a bot wallet holds (minus the fee) back to `to`. Returns null if empty. */
export async function sweepBot(
  conn: Connection,
  bot: PracticeBot,
  to: PublicKey
): Promise<string | null> {
  const bal = await conn.getBalance(bot.wallet.publicKey, "confirmed");
  if (bal <= TX_FEE_LAMPORTS) return null;
  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: bot.wallet.publicKey,
      toPubkey: to,
      lamports: bal - TX_FEE_LAMPORTS,
    })
  );
  return sendL1AsKeypair(conn, tx, bot.wallet);
}

// ─── Strategy ───────────────────────────────────────────────────────────────

export interface PricePoint {
  t: number; // ms
  p: number; // USD
}

export interface BotMemory {
  enteredAt: number;
  entryPrice: number;
}

/** Relative change (in basis points) between the price `lookbackMs` ago and now. */
function moveBps(history: PricePoint[], lookbackMs: number): number | null {
  if (history.length < 2) return null;
  const now = history[history.length - 1];
  let then = history[0];
  for (let i = history.length - 1; i >= 0; i--) {
    if (now.t - history[i].t >= lookbackMs) {
      then = history[i];
      break;
    }
  }
  if (then === now || then.p <= 0) return null;
  return ((now.p - then.p) / then.p) * 10_000;
}

/**
 * Decide which way a bot wants to be, or null to hold. Never returns the current
 * direction (pickBotSlot then finds a card for it).
 *
 * Thresholds are tiny on purpose: a 60s round on SOL usually moves only a few
 * basis points, and the bots should visibly trade, not sit flat.
 */
export function decideBotMove(
  style: BotStyle,
  history: PricePoint[],
  current: PositionDir,
  memory: BotMemory | null,
  now: number
): PositionDir | null {
  const rand = Math.random();
  let want: PositionDir | null = null;

  if (style === "momentum") {
    const m = moveBps(history, 5_000);
    if (m === null) want = rand < 0.5 ? POS_LONG : POS_SHORT;
    else if (m > 0.4) want = POS_LONG;
    else if (m < -0.4) want = POS_SHORT;
    else if (rand < 0.15) want = POS_FLAT;
  } else if (style === "contrarian") {
    const m = moveBps(history, 3_000);
    if (m === null) want = rand < 0.5 ? POS_SHORT : POS_LONG;
    else if (m > 0.6) want = POS_SHORT;
    else if (m < -0.6) want = POS_LONG;
    else if (current === POS_FLAT && rand < 0.3) want = rand < 0.15 ? POS_LONG : POS_SHORT;
  } else {
    // scalper: jump on short moves, bank small wins or cut quickly
    const m = moveBps(history, 2_000);
    if (current === POS_FLAT) {
      if (m !== null && Math.abs(m) > 0.2) want = m > 0 ? POS_LONG : POS_SHORT;
      else if (rand < 0.35) want = rand < 0.17 ? POS_LONG : POS_SHORT;
    } else if (memory && history.length) {
      const p = history[history.length - 1].p;
      const pnlBps =
        ((p - memory.entryPrice) / memory.entryPrice) * 10_000 * (current === POS_LONG ? 1 : -1);
      if (pnlBps > 0.8 || pnlBps < -0.6 || now - memory.enteredAt > 12_000) want = POS_FLAT;
    }
  }

  return want === null || want === current ? null : want;
}

/**
 * Turn a wanted direction into a play from the bot's real hand: a slot to play, FOLD_SLOT
 * to go flat, or null if it holds no unused card that way. Momentum swings big, the
 * contrarian picks the middle, the scalper keeps leverage low.
 */
export function pickBotSlot(
  style: BotStyle,
  want: PositionDir,
  hand: number[],
  usedMask: number
): number | null {
  if (want === POS_FLAT) return FOLD_SLOT;
  const options = hand
    .map((card, slot) => ({ card, slot }))
    .filter(({ card, slot }) => !isUsed(usedMask, slot) && cardDirection(card) === want)
    .sort((a, b) => cardLeverage(a.card) - cardLeverage(b.card));
  if (options.length === 0) return null;
  if (style === "momentum") return options[options.length - 1].slot;
  if (style === "scalper") return options[0].slot;
  return options[Math.floor((options.length - 1) / 2)].slot;
}

/**
 * Each bot acts on its own jittered rhythm so they don't move in lockstep. Cards play once,
 * so bots pace themselves across the round instead of spending the hand in seconds.
 */
export function nextBotDelayMs(style: BotStyle): number {
  const base = style === "scalper" ? 5_500 : style === "momentum" ? 8_000 : 9_500;
  return base + Math.random() * 3_000;
}
