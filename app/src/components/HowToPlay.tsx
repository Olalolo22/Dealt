/** Plain-words rules on the game screen. Open while waiting, tucked away once the clock runs. */
export function HowToPlay({ live }: { live: boolean }) {
  return (
    <details key={live ? "live" : "waiting"} className="card tape how-to" open={!live}>
      <summary>
        <div className="card-head">
          <h2 className="card-title">How to play</h2>
          <span className="card-note">Best score at the buzzer takes the pot</span>
        </div>
      </summary>
      <div className="card-body">
        <ol>
          <li>
            You get 5 cards. <strong>Long</strong> says the price will go up.{" "}
            <strong>Short</strong> says it will go down.
          </li>
          <li>
            The number multiplies what you win or lose. If the price rises 0.1%, Long 10x makes
            1% and Short 10x loses 1%.
          </li>
          <li>Tap a card to play it. Tap another to lock in your result and switch.</li>
          <li>Fold locks in your result and sits you out until your next card.</li>
          <li>Each card works once, so don&apos;t spend them all early.</li>
          <li>Others see your score, not your cards. Every hand is shown at the buzzer.</li>
        </ol>
      </div>
    </details>
  );
}
