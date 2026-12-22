# Deploying Dealt to Devnet

## 1. Tools

- Solana CLI **4.4.2** (Agave — Devnet requires sBPFv3)
- Anchor CLI **1.2.2** (`npm i -g @anchor-lang/cli@1.2.2` works)
- Rust (stable) and Node 20+

## 2. The program keypair

The program address in the code is `C123uzcNUPMMSp2cG92HdXab5MSTf9J5dtJySE2hagtR`.

- **If you have `dealt-keypair.json`** for that address: put it at `target/deploy/dealt-keypair.json`. Never commit it (`.gitignore` already blocks `*-keypair.json`).
- **If you'd rather use a new address:** `solana-keygen new -o target/deploy/dealt-keypair.json`, then `anchor keys sync`, and set `NEXT_PUBLIC_PROGRAM_ID` for the app (step 5).

## 3. Build

```bash
cargo test -p dealt
cd programs/dealt && cargo build-sbf --arch v3 && cd ../..
```

(`anchor build` also works. If it fails while parsing a toolchain version, run `cargo build-sbf --arch v3` directly as above.)

The program is about 564 KB. Deploying it holds roughly **2.9 SOL** on Devnet as a refundable deposit, plus fees.

## 4. Deploy

```bash
solana config set --url devnet
solana airdrop 2   # repeat, or use faucet.solana.com, until you have ~3.5 SOL
solana program deploy target/deploy/dealt.so --program-id target/deploy/dealt-keypair.json
```

Upgrades later: run the same `solana program deploy` command again.

## 5. The web app

```bash
cd app
npm install
npm run test:codec
npm run dev
```

Optional environment variables (`app/.env.local`):

| Variable | Default |
|---|---|
| `NEXT_PUBLIC_PROGRAM_ID` | `C123uzcNUPMMSp2cG92HdXab5MSTf9J5dtJySE2hagtR` |
| `NEXT_PUBLIC_SOLANA_RPC` | `https://api.devnet.solana.com` |
| `NEXT_PUBLIC_TEE_RPC` | `https://devnet-tee.magicblock.app` |
| `NEXT_PUBLIC_VRF_QUEUE` | `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc` |

On Vercel, set the project root to `app`.

## 6. First live round: what to watch

Play one duel against a practice bot and check the on-chain log in the room:

1. `start_and_delegate` lands on Solana.
2. `deal_hands (VRF request)` lands on the rollup, then the cards flip in within a few seconds.
3. `begin_round`, then each `play …`, then `finish_round`.

If the cards never arrive (status stays *Dealing*), the randomness callback didn't land. Copy the `deal_hands` signature from the log and check it on the rollup. The table can be aborted for refunds after 3 minutes.
