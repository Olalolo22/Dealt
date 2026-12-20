"use client";

import React from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { POS_LONG } from "@sdk/constants";
import { cardDirection, cardLabel, cardLeverage, cardRarity } from "@sdk/cards";

/** One trade card. A button when playable; a plain tile in revealed hands. */
export function TradeCard({
  card,
  slot,
  used,
  active,
  disabled,
  dealing,
  onPlay,
  small,
}: {
  card: number;
  slot: number;
  used?: boolean;
  active?: boolean;
  disabled?: boolean;
  dealing?: boolean;
  onPlay?: () => void;
  small?: boolean;
}) {
  const dir = cardDirection(card);
  const rarity = cardRarity(card);
  const cls = `trade-card ${dir === POS_LONG ? "long" : "short"} ${rarity} ${used ? "used" : ""} ${
    active ? "active" : ""
  } ${dealing ? "dealing" : ""} ${small ? "small" : ""}`;
  const body = (
    <>
      {!small && (
        <span className="tc-key" aria-hidden="true">
          {slot + 1}
        </span>
      )}
      <span className="tc-dir">
        {dir === POS_LONG ? <ArrowUp size={small ? 12 : 18} strokeWidth={3} /> : <ArrowDown size={small ? 12 : 18} strokeWidth={3} />}
        {!small && <span className="tc-word">{dir === POS_LONG ? "Long" : "Short"}</span>}
      </span>
      <span className="tc-lev">{cardLeverage(card)}x</span>
      {!small && (
        <span className="tc-foot">{used ? (active ? "In play" : "Played") : rarity}</span>
      )}
    </>
  );
  if (!onPlay) {
    return (
      <span className={cls} style={{ "--i": slot } as React.CSSProperties} title={cardLabel(card)}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cls}
      style={{ "--i": slot } as React.CSSProperties}
      disabled={disabled}
      onClick={onPlay}
      aria-pressed={active}
      aria-keyshortcuts={String(slot + 1)}
      aria-label={`${cardLabel(card)}${used ? (active ? ", in play" : ", already played") : ""}`}
    >
      {body}
    </button>
  );
}
