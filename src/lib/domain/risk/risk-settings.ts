/**
 * What the server does when an action matches a risky-action rule, and when it pauses an account
 * (SPEC-RISKY-ACTIONS): **security work**. Browser-safe.
 */
export const RISK_MODES = ['off', 'watch', 'on'] as const;

export type RiskMode = (typeof RISK_MODES)[number];

/** Held actions by one account within `PAUSE_WINDOW_MS` that pause it. */
export const PAUSE_HELD_ACTIONS = ['2', '3', '5', '10'] as const;

/** Different machines one account opens within `PAUSE_WINDOW_MS` that pause it. */
export const PAUSE_MACHINES = ['5', '10', '20', '50'] as const;

export const PAUSE_WINDOW_MS = 10 * 60_000;
