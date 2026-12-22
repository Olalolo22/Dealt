# Dealt

**Rip a pack of trades. Play them against the live market. Best hand takes the pot.**

Built for **MagicBlock Solana Blitz v11: Play the Market**. Runs on Solana Devnet with test SOL.

---

## What it is

You and your opponents each put the same stake into a pot. Then everyone rips a pack.

A fair random draw deals each player **five trade cards**, like *Long 10x*, *Short 25x* or a rare *Long 50x*. Nobody else can see your hand.

When the clock starts, you play your cards against one live price (SOL, BTC or ETH) for 60 seconds. Each card plays once. Playing a new card closes the one you're holding and banks its score. You can fold to flat any time.

At the buzzer every hand flips face up, and the best score takes the whole pot.

Luck decides what you're dealt. Skill decides when you play it.

**Two ways to play:**

- **Quick duel:** you against one player (or a practice bot).
- **Open table:** up to six players, one pot.

## How a round works

1. **Stake.** Everyone's SOL goes into a vault on Solana. It stays there the whole round.
2. **Rip.** One random draw from MagicBlock deals every player five cards, sealed so only you can see yours.
3. **Play.** The clock runs. Tap a card (or press 1-5) to play it, Space to fold. Every play is instant, free, and needs no wallet popup.
4. **Reveal.** At zero, every open card closes at the live price and every hand flips face up.
5. **Payout.** The best score takes the pot straight to their wallet. Ties split it equally.

No one to play with? Add a practice bot. It's a real player with its own wallet, its own stake and its own sealed hand, and it hands its SOL back to you after the round.

## The cards

There are eight cards: Long or Short, at four levels of leverage.

| Leverage | Rarity | Chance per card |
|---|---|---|
| 5x | Common | 40% |
| 10x | Common | 35% |
| 25x | Rare | 18% |
| 50x | Epic | 7% |

Two rules keep it a trading game and not a coin flip:

- **Every hand has at least one Long and one Short**, so you can always trade the way the market actually moves.
- **Each card plays once.** Do you open with your 50x, or save it for the last ten seconds?

## Why hands are sealed

If everyone could see everyone's cards, the game would break. The leader could see a rival holding a big Short and simply copy the move to freeze the lead.

So your hand is sealed until the buzzer:

- **Hidden while the clock runs:** your cards, which ones you've played, and the card you're holding.
- **Public the whole time:** who's playing, the pot, each player's banked score, and how many cards they've played.
- **Revealed at the buzzer:** every hand, what was played, and what each player was holding at zero.

One honest limit: when someone closes a card, their banked score jumps, and the size of the jump hints at what they held. The card they hold now still stays hidden.

## How MagicBlock makes it work

- **A deal nobody can rig.** MagicBlock's verifiable randomness (VRF) sends one random value that deals the whole table. Every hand is worked out from it on-chain, so neither the players nor we can pick the cards.
- **Sealed hands.** The table runs on MagicBlock's private rollup, inside a secure hardware enclave. Each hand is sealed before the deal, so only its owner can read it until the buzzer.
- **Instant, free plays with no popups.** Plays happen on the rollup, where transactions cost nothing. Your browser holds a temporary key for the table, so you don't approve every tap.
- **Live prices where the trades happen.** Pyth prices update right inside the rollup, so every play uses a fresh price.
- **Your money never leaves Solana.** Only the table and the hands move to the rollup. At the buzzer they come back to Solana, and the vault pays the winner there, where anyone can check it.

## Keeping the money safe

- **No timing the close.** Settlement only uses a live price within 3 seconds of the buzzer. After that, cards close at the last traded price.
- **Fresh prices only.** Any price older than 10 seconds is rejected.
- **One play per card.** The program refuses a card that's already been played.
- **Nothing gets stuck.** If a table never starts, the randomness never arrives, or nobody starts the clock after the deal, anyone can abort it after 3 minutes and every player gets their stake back.
- **Fair payouts.** Tied winners split the pot equally, and each seat can only claim once.

---

## For developers

<details>
<summary><strong>Addresses (Devnet)</strong></summary>

| What | Address |
|---|---|
| Dealt program | `C123uzcNUPMMSp2cG92HdXab5MSTf9J5dtJySE2hagtR` |
| MagicBlock private rollup | `https://devnet-tee.magicblock.app` (needs a sign-in token) |
| Private rollup validator | `MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo` |
| MagicBlock VRF program | `Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz` |
| VRF queue on the rollup | `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc` |
| Delegation program | `DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh` |
| Permission program | `ACLseoPoyC3cBqoUtkbjZ4aDrkurZW86v19pXz2XQnp1` |
| Pyth Lazer oracle program | `PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd` |

</details>

<details>
<summary><strong>How the pieces fit</strong></summary>

```mermaid
flowchart LR
    subgraph L1["Solana Devnet"]
        V["Vault (the pot, never leaves Solana)"]
        A1["Table"]
        H1["Each player's sealed hand"]
        W["Winner's wallet"]
    end

    subgraph ER["MagicBlock private rollup"]
        A2["Table (banked scores, public)"]
        H2["Sealed hands (owner only)"]
        VRF["MagicBlock VRF"]
        PYTH["Pyth Lazer prices"]
    end

    H1 -->|"1. join: stake to vault, hand to rollup"| H2
    A1 -->|"2. start the table"| A2
    A2 -->|"3. deal: seal hands, request randomness"| VRF
    VRF -->|"4. callback deals 5 cards per hand"| H2
    PYTH --> H2
    H2 -->|"5. play cards"| A2
    A2 -->|"6. buzzer: reveal, back to Solana"| A1
    H2 --> H1
    A1 -->|"7. claim"| W
    V -->|"pot"| W
```

</details>

<details>
<summary><strong>Program instructions</strong></summary>

| Instruction | Where | Who signs | What it does |
|---|---|---|---|
| `create_room` | Solana | Creator | Makes the vault, the table and the creator's hand; stakes the creator's SOL. 2-6 seats (a duel is 2) |
| `join_room` | Solana | Player | Stakes into the vault and makes the player's hand (next free seat) |
| `delegate_hand` | Solana | Player | Moves the hand to the private rollup (same transaction as create/join) |
| `cancel_room` | Solana | Creator | Refunds a creator nobody joined |
| `abort_stale_lobby` | Solana | Any seated player | Unlocks refunds for a table the creator never started (after 15 minutes) |
| `start_and_delegate` | Solana | Creator | Checks every hand is on the rollup, then moves the table there (needs 2+ players) |
| `deal_hands` | Rollup | Any seated player | Seals every hand, then requests one VRF value |
| `callback_deal_hands` | Rollup | MagicBlock VRF only | Deals 5 cards into every sealed hand from that value |
| `begin_round` | Rollup | Any seated player | Starts the clock at the live price |
| `play_card` | Rollup | Player or temp key | Plays a card (slot 0-4) or folds (255). Banks the old card, opens the new one |
| `finish_round` | Rollup | Anyone | Closes every card, reveals every hand, picks the winner, returns everything to Solana |
| `abort_stale_room` | Rollup | Anyone | Returns a table that never went live to Solana for refunds (after 3 minutes) |
| `claim_payout` | Solana | Anyone | Pays a winner, splits a tie, or refunds an aborted table, one seat at a time |

</details>

<details>
<summary><strong>Run it yourself</strong></summary>

```bash
# Program: unit tests and build (Solana 4.4+, Anchor 1.2.2)
cargo test -p dealt
cd programs/dealt && cargo build-sbf --arch v3

# Web app
cd app
npm install
npm run test:codec   # client vs. program: IDL + real account bytes
npm run dev
```

Open `http://localhost:3000` with a wallet on Devnet. Use a second browser or the built-in Devnet burner wallet to play yourself, or duel a practice bot.

Deploy steps are in [DEPLOY.md](DEPLOY.md).

</details>

<details>
<summary><strong>Tests</strong></summary>

- **Program (19 tests):** card encoding, every hand has a long and a short, the published odds hold over 20,000 cards, leverage comes from the card, a card plays once, fold rules, closing-price window, winners and ties, payout and refund maths, account sizes, and writing the sample accounts the client check reads.
- **Client (229 checks):** every instruction the app builds matches the program's generated IDL (discriminators, accounts, signer and writable flags), and every decoder reads the exact bytes the Rust program writes.

</details>
