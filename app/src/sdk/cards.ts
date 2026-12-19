import {
  NO_CARD,
  PNL_SCALE,
  POS_FLAT,
  POS_LONG,
  POS_SHORT,
  PositionDir,
} from "./constants";

/**
 * The deck, mirroring programs/dealt/src/cards.rs.
 * A card id is one byte: bit 0 = direction (0 long, 1 short), bits 1-2 = leverage tier.
 */

export const TIER_LEVERAGE = [5, 10, 25, 50] as const;
export const TIER_WEIGHTS = [40, 35, 18, 7] as const; // draw odds, out of 100
export const TIER_NAME = ["Common", "Common", "Rare", "Epic"] as const;
export type Rarity = "common" | "rare" | "epic";

export function isCard(card: number): boolean {
  return card >= 0 && card < 8;
}

export function cardDirection(card: number): PositionDir {
  if (!isCard(card)) return POS_FLAT;
  return (card & 1) === 0 ? POS_LONG : POS_SHORT;
}

export function cardTier(card: number): number {
  return (card >> 1) & 0b11;
}

export function cardLeverage(card: number): number {
  return isCard(card) ? TIER_LEVERAGE[cardTier(card)] : 0;
}

export function cardRarity(card: number): Rarity {
  const t = cardTier(card);
  return t === 3 ? "epic" : t === 2 ? "rare" : "common";
}

export function cardLabel(card: number): string {
  if (!isCard(card)) return "Flat";
  return `${cardDirection(card) === POS_LONG ? "Long" : "Short"} ${cardLeverage(card)}x`;
}

/** Score change from holding `card` from entry to current price, in 1e-6 units. */
export function cardPnl(card: number, entryPrice: bigint, currentPrice: bigint): bigint {
  if (card === NO_CARD || !isCard(card) || entryPrice <= 0n || currentPrice <= 0n) {
    return 0n;
  }
  const diff = currentPrice - entryPrice;
  return (
    (BigInt(cardDirection(card)) * BigInt(cardLeverage(card)) * diff * BigInt(PNL_SCALE)) /
    entryPrice
  );
}

export function isUsed(usedMask: number, slot: number): boolean {
  return (usedMask & (1 << slot)) !== 0;
}

export function cardsLeft(usedMask: number, handSize = 5): number {
  let n = 0;
  for (let i = 0; i < handSize; i++) if (!isUsed(usedMask, i)) n++;
  return n;
}
