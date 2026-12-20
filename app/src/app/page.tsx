"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Connection, LAMPORTS_PER_SOL, Transaction } from "@solana/web3.js";
import { ArrowRight, RefreshCw } from "lucide-react";
import { TopBar } from "@/components/TopBar";
import { useWallet } from "@/lib/wallet";
import { getOrCreateSessionKey } from "@/lib/session";
import { useAllMarkets } from "@/lib/useOracleStream";
import { fmtSol, isLinkOnlyRoom, LINK_ONLY_ROOM_FLAG } from "@/lib/pit";
import {
  ArenaAccount,
  buildCreateRoomIx,
  buildDelegateHandIx,
  decodeArena,
  DISCRIMINATORS,
  findHandPda,
} from "@sdk/codec";
import {
  ARENA_ACCOUNT_SIZE,
  DEALT_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  MARKET_FEEDS,
  marketFromFeed,
  SOLANA_L1_RPC,
} from "@sdk/constants";

type MarketKey = "SOL" | "BTC" | "ETH";
type RoomTab = "open" | "trading" | "settled";

interface DiscoveredRoom {
  roomId: string;
  arena: ArenaAccount;
  delegated: boolean;
}

const MARKETS: MarketKey[] = ["SOL", "BTC", "ETH"];

const STAKE_PRESETS = [
  { label: "Free", lamports: 0n },
  { label: "0.01", lamports: 10_000_000n },
  { label: "0.05", lamports: 50_000_000n },
  { label: "0.10", lamports: 100_000_000n },
];

const DURATION_PRESETS = [30, 60, 90];
type GameMode = "duel" | "table";
const TABLE_SEAT_PRESETS = [3, 4, 6];

const ROUND_STEPS = [
  {
    name: "Stake",
    desc: "Everyone puts the same SOL into a vault on Solana.",
  },
  {
    name: "Rip",
    desc: "One fair random draw deals every player five trade cards, like Long 10x or Short 50x. Only you can see your hand.",
  },
  {
    name: "Play",
    desc: "Play your cards against the live price. Each card plays once, and you can fold to flat any time. No gas, no popups.",
  },
  {
    name: "Reveal",
    desc: "At the buzzer every hand flips open. The best score takes the pot straight to their wallet. Ties split equally.",
  },
];

function roomTab(r: DiscoveredRoom): RoomTab {
  if (r.arena.status === "Finished" || r.arena.status === "Aborted") {
    return "settled";
  }
  if (r.delegated || r.arena.status !== "Lobby") return "trading";
  return "open";
}

const TAB_LABEL: Record<RoomTab, string> = {
  open: "Open",
  trading: "In play",
  settled: "Settled",
};

/** Simple ARIA radio group helper: arrow keys move the selection. */
function onRadioKeys<T>(
  e: React.KeyboardEvent,
  options: readonly T[],
  current: T,
  set: (v: T) => void
) {
  const i = options.indexOf(current);
  let next: T | null = null;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") {
    next = options[(i + 1) % options.length];
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
    next = options[(i - 1 + options.length) % options.length];
  }
  if (next === null) return;
  e.preventDefault();
  set(next);
  // Roving focus: follow the selection once React re-renders
  const group = e.currentTarget as HTMLElement;
  requestAnimationFrame(() => {
    group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  });
}

export default function LobbyPage() {
  const router = useRouter();
  const { publicKey, connected, openModal, sendL1Transaction } = useWallet();
  const { prices, erSlot } = useAllMarkets();

  const [marketKey, setMarketKey] = useState<MarketKey>("SOL");
  const [stakeLamports, setStakeLamports] = useState<bigint>(10_000_000n);
  const [durationSecs, setDurationSecs] = useState<number>(60);
  const [mode, setMode] = useState<GameMode>("duel");
  const [tableSeats, setTableSeats] = useState<number>(4);
  const maxPlayers = mode === "duel" ? 2 : tableSeats;
  // "Invite link only" rooms stay off the public room list
  const [linkOnly, setLinkOnly] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [roomLookup, setRoomLookup] = useState("");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [rooms, setRooms] = useState<DiscoveredRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [tab, setTab] = useState<RoomTab>("open");

  const l1Conn = useMemo(() => new Connection(SOLANA_L1_RPC, "confirmed"), []);

  const fetchOnChainRooms = useCallback(async () => {
    setLoadingRooms(true);
    try {
      const accounts = await l1Conn.getProgramAccounts(DEALT_PROGRAM_ID, {
        filters: [{ dataSize: ARENA_ACCOUNT_SIZE }],
      });
      const parsed: DiscoveredRoom[] = [];
      for (const acc of accounts) {
        try {
          if (
            acc.account.data[0] !== DISCRIMINATORS.account_Arena[0] ||
            acc.account.data[1] !== DISCRIMINATORS.account_Arena[1]
          ) {
            continue;
          }
          const arena = decodeArena(acc.account.data);
          parsed.push({
            roomId: arena.roomId.toString(),
            arena,
            delegated: acc.account.owner.equals(DELEGATION_PROGRAM_ID),
          });
        } catch {
          // ignore non-arena accounts
        }
      }
      parsed.sort((a, b) => Number(b.arena.roomId - a.arena.roomId));
      const recent = parsed.slice(0, 40);

      // A table whose creator's hand was never made can never start: hide it unless finished.
      const seatInfos = recent.length
        ? await l1Conn.getMultipleAccountsInfo(
            recent.map((r) => findHandPda(r.arena.roomId, 0)[0]),
            "confirmed"
          )
        : [];
      setRooms(
        recent.filter(
          (r, i) =>
            seatInfos[i] !== null ||
            r.arena.status === "Finished" ||
            r.arena.status === "Aborted"
        )
      );
    } catch {
      // Program may not have rooms yet or RPC busy
    } finally {
      setLoadingRooms(false);
    }
  }, [l1Conn]);

  useEffect(() => {
    fetchOnChainRooms();
  }, [fetchOnChainRooms]);

  // Link-only rooms are left out, except ones you're sitting in yourself
  const listedRooms = useMemo(
    () =>
      rooms.filter(
        (r) =>
          !isLinkOnlyRoom(r.arena.roomId) ||
          (!!publicKey &&
            r.arena.players
              .slice(0, r.arena.playerCount)
              .some((p) => p.wallet.equals(publicKey)))
      ),
    [rooms, publicKey]
  );

  const counts = useMemo(() => {
    const c: Record<RoomTab, number> = { open: 0, trading: 0, settled: 0 };
    for (const r of listedRooms) c[roomTab(r)] += 1;
    return c;
  }, [listedRooms]);

  const visibleRooms = useMemo(
    () => listedRooms.filter((r) => roomTab(r) === tab).slice(0, 12),
    [listedRooms, tab]
  );

  const handleCreateRoom = async () => {
    setError(null);
    if (!connected || !publicKey) {
      openModal();
      return;
    }

    setCreating(true);
    try {
      const roomId = BigInt(Date.now()) | (linkOnly ? LINK_ONLY_ROOM_FLAG : 0n);
      const sessionKey = getOrCreateSessionKey(roomId.toString(), publicKey.toBase58());
      const ix = buildCreateRoomIx({
        creator: publicKey,
        roomId,
        entryFeeLamports: stakeLamports,
        durationSecs,
        maxPlayers,
        priceFeed: MARKET_FEEDS[marketKey].address,
        sessionKey: sessionKey.publicKey,
      });

      // Your hand is created sealed and handed to MagicBlock's private rollup in the same step
      const tx = new Transaction().add(
        ix,
        buildDelegateHandIx({ payer: publicKey, roomId, seatIndex: 0 })
      );
      await sendL1Transaction(tx);
      router.push(`/room/${roomId.toString()}`);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "The game wasn't created. Check your wallet is on Devnet and has enough SOL, then try again."
      );
    } finally {
      setCreating(false);
    }
  };

  const handleJoinById = (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    const cleaned = roomLookup.trim().replace(/^.*\/room\//, "");
    if (!/^\d+$/.test(cleaned)) {
      setLookupError("Game codes are numbers. Paste the code or the full invite link.");
      return;
    }
    router.push(`/room/${cleaned}`);
  };

  const stakeSol = Number(stakeLamports) / LAMPORTS_PER_SOL;
  const fullPotSol = stakeSol * maxPlayers;

  const createLabel = creating
    ? "Waiting for your wallet…"
    : !connected
      ? "Connect wallet to create"
      : stakeLamports > 0n
        ? `${mode === "duel" ? "Start a duel" : "Open a table"} for ${fmtSol(stakeSol)} SOL`
        : mode === "duel"
          ? "Start a free duel"
          : "Open a free table";

  return (
    <main className="shell">
      <TopBar erSlot={erSlot} />

      <div className="lobby">
        {/* ── Hero ─────────────────────────────────────────────── */}
        <section aria-labelledby="hero-title">
          <h1 id="hero-title" className="hero-title">
            <span>Rip a pack of trades.</span>
            <span>Play the market.</span>
            <span className="ghost">Take the pot.</span>
          </h1>
          <p className="hero-lead">
            Everyone stakes SOL and rips a pack of <strong>five trade cards</strong>:
            Long or Short at 5x, 10x, 25x or a rare 50x. Play them against a live price
            over one minute. Each card plays once. The best hand at the buzzer{" "}
            <strong>takes the pot</strong>.
          </p>
          <p className="hero-lead">
            Duel one player or take on a table of six. Your hand stays{" "}
            <strong>sealed until the buzzer</strong>, so nobody knows what you&apos;re
            holding until every card flips.
          </p>

          <ol className="round-steps" aria-label="How a round works">
            {ROUND_STEPS.map((s, i) => (
              <li key={s.name}>
                <span className="step-n" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="step-name">{s.name}</span>
                <span className="step-desc">{s.desc}</span>
              </li>
            ))}
          </ol>
        </section>

        {/* ── Order ticket ─────────────────────────────────────── */}
        <aside className="card ticket" aria-labelledby="ticket-title">
          <div className="ticket-head">
            <h2 id="ticket-title" className="card-title">
              Start a game
            </h2>
            <p>Pick a duel or a table, then the market and stake. Share the invite link next.</p>
          </div>

          <div className="ticket-body">
            {error && (
              <div className="banner error" role="alert">
                {error}
              </div>
            )}

            <fieldset>
              <legend className="field-legend">Game</legend>
              <div
                className="mode-row"
                role="radiogroup"
                aria-label="Game"
                onKeyDown={(e) => onRadioKeys(e, ["duel", "table"] as GameMode[], mode, setMode)}
              >
                {(["duel", "table"] as GameMode[]).map((m) => {
                  const checked = mode === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="mode-opt"
                      onClick={() => setMode(m)}
                    >
                      <span className="mode-name">{m === "duel" ? "Quick duel" : "Open table"}</span>
                      <span className="mode-desc">
                        {m === "duel" ? "You vs one player or bot" : "Up to six hands at once"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <legend className="field-legend">Market</legend>
              <div
                className="market-board"
                role="radiogroup"
                aria-label="Market"
                onKeyDown={(e) => onRadioKeys(e, MARKETS, marketKey, setMarketKey)}
              >
                {MARKETS.map((k) => {
                  const tick = prices[k];
                  const decimals = k === "SOL" ? 3 : 0;
                  const checked = marketKey === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="market-opt"
                      onClick={() => setMarketKey(k)}
                    >
                      <span className="market-sym">{k}</span>
                      <span className="market-px">
                        {tick
                          ? `$${tick.priceUsd.toLocaleString(undefined, {
                              minimumFractionDigits: decimals,
                              maximumFractionDigits: decimals,
                            })}`
                          : "Loading…"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <legend className="field-legend">
                Stake per player <span>SOL</span>
              </legend>
              <div
                className="choice-row"
                role="radiogroup"
                aria-label="Stake per player"
                onKeyDown={(e) =>
                  onRadioKeys(
                    e,
                    STAKE_PRESETS.map((p) => p.lamports),
                    stakeLamports,
                    setStakeLamports
                  )
                }
              >
                {STAKE_PRESETS.map((p) => {
                  const checked = stakeLamports === p.lamports;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="choice"
                      onClick={() => setStakeLamports(p.lamports)}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <legend className="field-legend">Round length</legend>
              <div
                className="choice-row"
                role="radiogroup"
                aria-label="Round length"
                onKeyDown={(e) =>
                  onRadioKeys(e, DURATION_PRESETS, durationSecs, setDurationSecs)
                }
              >
                {DURATION_PRESETS.map((sec) => {
                  const checked = durationSecs === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="choice"
                      onClick={() => setDurationSecs(sec)}
                    >
                      {sec}s
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {mode === "table" && (
              <fieldset>
                <legend className="field-legend">
                  Seats <span>Up to {tableSeats} players</span>
                </legend>
                <div
                  className="choice-row"
                  role="radiogroup"
                  aria-label="Seats"
                  onKeyDown={(e) => onRadioKeys(e, TABLE_SEAT_PRESETS, tableSeats, setTableSeats)}
                >
                  {TABLE_SEAT_PRESETS.map((n) => {
                    const checked = tableSeats === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked ? 0 : -1}
                        className="choice"
                        onClick={() => setTableSeats(n)}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <fieldset>
              <legend className="field-legend">
                Who can find it{" "}
                <span>{linkOnly ? "Only people with the link" : "Anyone, on the room list"}</span>
              </legend>
              <div
                className="choice-row"
                role="radiogroup"
                aria-label="Who can find it"
                onKeyDown={(e) => onRadioKeys(e, [false, true], linkOnly, setLinkOnly)}
              >
                {[false, true].map((v) => {
                  const checked = linkOnly === v;
                  return (
                    <button
                      key={String(v)}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      className="choice"
                      onClick={() => setLinkOnly(v)}
                    >
                      {v ? "Invite link only" : "Room list"}
                    </button>
                  );
                })}
              </div>
              {linkOnly && (
                <p className="field-hint">
                  Kept off the room list. It&apos;s still on Solana, so it&apos;s unlisted, not secret.
                </p>
              )}
            </fieldset>

            <div className="ticket-total">
              <span>Pot when full</span>
              <strong>
                {stakeLamports > 0n ? `${fmtSol(fullPotSol)} SOL` : "Free"}
              </strong>
            </div>

            <button
              type="button"
              id="create-arena-btn"
              className="btn btn-primary btn-lg btn-block"
              onClick={handleCreateRoom}
              disabled={creating}
            >
              {creating && <span className="spinner" aria-hidden="true" />}
              {createLabel}
            </button>

            <p className="ticket-fine">
              Stakes stay in a vault on Solana the whole time. MagicBlock VRF deals the
              cards, so nobody can rig a pack. Hands live on MagicBlock&apos;s private
              rollup, a sealed enclave that hides every card until the buzzer and makes
              each play instant and free.
            </p>
          </div>
        </aside>

        {/* ── Rooms board ──────────────────────────────────────── */}
        <section className="rooms" aria-labelledby="rooms-title">
          <div className="rooms-head">
            <h2 id="rooms-title">Games</h2>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <div className="tabs" role="tablist" aria-label="Filter games">
                {(Object.keys(TAB_LABEL) as RoomTab[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    className="tab"
                    onClick={() => setTab(t)}
                  >
                    {TAB_LABEL[t]}
                    <span className="count">{counts[t]}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-quiet btn-icon"
                onClick={fetchOnChainRooms}
                disabled={loadingRooms}
                aria-label="Refresh games"
                title="Refresh games"
              >
                {loadingRooms ? (
                  <span className="spinner" aria-hidden="true" />
                ) : (
                  <RefreshCw size={16} />
                )}
              </button>
            </div>
          </div>

          <div className="room-list" role="tabpanel" aria-live="polite">
            {visibleRooms.length === 0 ? (
              <div className="empty">
                {loadingRooms ? (
                  <strong>Looking for games on Devnet…</strong>
                ) : tab === "open" ? (
                  <>
                    <strong>No open games right now.</strong>
                    Start a duel and send the link to a friend, or fill the seat with a
                    practice bot and play right away.
                  </>
                ) : tab === "trading" ? (
                  <>
                    <strong>No cards in play right now.</strong>
                    Games show up here once their cards are dealt.
                  </>
                ) : (
                  <>
                    <strong>No finished games yet.</strong>
                    Finished rounds and their winners land here.
                  </>
                )}
              </div>
            ) : (
              visibleRooms.map((room) => {
                const { roomId, arena } = room;
                const t = roomTab(room);
                const market = marketFromFeed(arena.priceFeed);
                const entry = Number(arena.entryFee) / LAMPORTS_PER_SOL;
                const potSol = entry * arena.playerCount;
                const full = arena.playerCount >= arena.maxPlayers;
                return (
                  <div key={roomId} className="room-row">
                    <span className="room-sym">{market.symbol.split("/")[0]}</span>
                    <span className="room-kind">{arena.maxPlayers === 2 ? "Duel" : "Table"}</span>
                    <div className="room-meta">
                      <span className={`status-tag ${t}`}>
                        {arena.status === "Aborted" ? "Aborted" : TAB_LABEL[t]}
                      </span>
                      <span
                        className="seat-pips"
                        aria-label={`${arena.playerCount} of ${arena.maxPlayers} players`}
                        title={`${arena.playerCount} of ${arena.maxPlayers} players`}
                      >
                        {Array.from({ length: arena.maxPlayers }).map((_, i) => (
                          <i key={i} className={i < arena.playerCount ? "on" : ""} />
                        ))}
                      </span>
                      <span>{arena.durationSecs.toString()}s</span>
                      <span>{entry > 0 ? `${fmtSol(entry)} SOL in` : "Free"}</span>
                      <span className="room-code">#{roomId.slice(-6)}</span>
                      {isLinkOnlyRoom(roomId) && <span className="room-tag">Link only</span>}
                    </div>
                    <div className="room-pot">
                      <strong>{entry > 0 ? fmtSol(potSol) : "Free"}</strong>
                      <span>{entry > 0 ? "SOL pot" : "No stake"}</span>
                    </div>
                    <button
                      type="button"
                      className={`btn ${t === "open" && !full ? "btn-primary" : ""}`}
                      onClick={() => router.push(`/room/${roomId}`)}
                    >
                      {t === "open" && !full
                        ? "Join"
                        : arena.status === "Aborted"
                          ? "Refunds"
                          : t === "settled"
                            ? "Results"
                            : "Watch"}
                      <ArrowRight size={15} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <form className="lookup" onSubmit={handleJoinById}>
            <label htmlFor="room-lookup" className="sr-only">
              Game code or invite link
            </label>
            <input
              id="room-lookup"
              className="input"
              placeholder="Have an invite? Paste the game code or link"
              value={roomLookup}
              onChange={(e) => setRoomLookup(e.target.value)}
              aria-invalid={!!lookupError}
              aria-describedby={lookupError ? "lookup-error" : undefined}
            />
            <button type="submit" className="btn">
              Go to game
            </button>
          </form>
          {lookupError && (
            <p
              id="lookup-error"
              role="alert"
              style={{ margin: "8px 0 0", color: "var(--bear)", fontSize: "0.875rem" }}
            >
              {lookupError}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
