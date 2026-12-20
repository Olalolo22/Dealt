import { PublicKey } from "@solana/web3.js";

export const DEALT_PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_PROGRAM_ID ||
    "C123uzcNUPMMSp2cG92HdXab5MSTf9J5dtJySE2hagtR"
);

export const DELEGATION_PROGRAM_ID = new PublicKey(
  "DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh"
);
export const MAGIC_PROGRAM_ID = new PublicKey(
  "Magic11111111111111111111111111111111111111"
);
export const MAGIC_CONTEXT_ID = new PublicKey(
  "MagicContext1111111111111111111111111111111"
);
export const ORACLE_PROGRAM_ID = new PublicKey(
  "PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd"
);

// MagicBlock VRF (verifiable randomness). The ephemeral queue serves requests made on a rollup.
export const VRF_PROGRAM_ID = new PublicKey(
  "Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz"
);
export const VRF_EPHEMERAL_QUEUE = new PublicKey(
  process.env.NEXT_PUBLIC_VRF_QUEUE ||
    "5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc"
);
export const SLOT_HASHES_SYSVAR = new PublicKey(
  "SysvarS1otHashes111111111111111111111111111"
);

// Public Devnet endpoints
export const SOLANA_L1_RPC =
  process.env.NEXT_PUBLIC_SOLANA_RPC || "https://api.devnet.solana.com";
export const SOLANA_L1_WS =
  process.env.NEXT_PUBLIC_SOLANA_WS || "wss://api.devnet.solana.com";

// Tables and sealed hands run on MagicBlock's Private Ephemeral Rollup (Intel TDX TEE).
// Every request to it needs an auth token (see lib/tee.ts). Pinned on-chain in
// start_and_delegate / delegate_hand.
export const TEE_RPC_URL = (
  process.env.NEXT_PUBLIC_TEE_RPC || "https://devnet-tee.magicblock.app"
).replace(/\/$/, "");
export const TEE_VALIDATOR_PUBKEY = new PublicKey(
  "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo"
);
export const PERMISSION_PROGRAM_ID = new PublicKey(
  "ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1"
);
export const EPHEMERAL_VAULT_ID = new PublicKey(
  "MagicVau1t999999999999999999999999999999999"
);

// Public MagicBlock US Devnet rollup: streams the same Pyth Lazer prices to the chart.
export const ER_VALIDATORS = {
  us: {
    label: "US Devnet ER",
    rpc: "https://devnet-us.magicblock.app",
    ws: "wss://devnet-us.magicblock.app",
    pubkey: new PublicKey("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd"),
  },
} as const;

export const DEFAULT_ER = ER_VALIDATORS.us;
export const ER_RPC_URL = process.env.NEXT_PUBLIC_ER_RPC || DEFAULT_ER.rpc;
export const ER_WS_URL = process.env.NEXT_PUBLIC_ER_WS || DEFAULT_ER.ws;
export const ER_VALIDATOR_PUBKEY = DEFAULT_ER.pubkey;

// Live MagicBlock Pyth Lazer price feeds on the devnet rollup (8 decimals)
export interface MarketFeed {
  id: "SOL" | "BTC" | "ETH";
  symbol: string;
  name: string;
  address: PublicKey;
  decimals: number;
}

export const MARKET_FEEDS: Record<"SOL" | "BTC" | "ETH", MarketFeed> = {
  SOL: {
    id: "SOL",
    symbol: "SOL/USD",
    name: "Solana",
    address: new PublicKey("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu"),
    decimals: 8,
  },
  BTC: {
    id: "BTC",
    symbol: "BTC/USD",
    name: "Bitcoin",
    address: new PublicKey("71wtTRDY8Gxgw56bXFt2oc6qeAbTxzStdNiC425Z51sr"),
    decimals: 8,
  },
  ETH: {
    id: "ETH",
    symbol: "ETH/USD",
    name: "Ethereum",
    address: new PublicKey("5vaYr1hpv8yrSpu8w3K95x22byYxUJCCNCSYJtqVWPvG"),
    decimals: 8,
  },
};

export function marketFromFeed(feed: PublicKey): MarketFeed {
  const b58 = feed.toBase58();
  for (const m of Object.values(MARKET_FEEDS)) {
    if (m.address.toBase58() === b58) return m;
  }
  return MARKET_FEEDS.SOL;
}

export const VAULT_SEED = new TextEncoder().encode("vault");
export const ARENA_SEED = new TextEncoder().encode("arena");
export const HAND_SEED = new TextEncoder().encode("hand");
export const IDENTITY_SEED = new TextEncoder().encode("identity");
export const PERMISSION_SEED = new TextEncoder().encode("permission:");
export const DELEGATE_BUFFER_TAG = new TextEncoder().encode("buffer");
export const DELEGATION_RECORD_TAG = new TextEncoder().encode("delegation");
export const DELEGATION_METADATA_TAG = new TextEncoder().encode(
  "delegation-metadata"
);

// Byte sizes, mirroring programs/dealt/src/state.rs (checked by scripts/test-codec.ts)
export const VAULT_ACCOUNT_SIZE = 68;
export const PLAYER_SEAT_SIZE = 96;
export const ARENA_ACCOUNT_SIZE = 726;
export const HAND_ACCOUNT_SIZE = 100;

export const MAX_PLAYERS = 6;
export const MIN_PLAYERS = 2;
export const HAND_SIZE = 5;
export const NO_CARD = 255;
export const FOLD_SLOT = 255;
export const PNL_SCALE = 1_000_000; // 10_000 = +1.00%
export const NO_WINNER = 255;
export const MAX_ORACLE_AGE_SECS = 10;
export const SETTLE_GRACE_SECS = 3;
export const STALE_ROOM_TIMEOUT_SECS = 180;
/** Mirrors L1_LOBBY_TIMEOUT_SECS: joined-but-never-started rooms become abortable by seated players. */
export const L1_LOBBY_TIMEOUT_SECS = 900;

export const POS_SHORT = -1 as const;
export const POS_FLAT = 0 as const;
export const POS_LONG = 1 as const;
export type PositionDir = typeof POS_SHORT | typeof POS_FLAT | typeof POS_LONG;
