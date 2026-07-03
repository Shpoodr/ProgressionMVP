/**
 * Progression Forge — core data model (chunk 1).
 *
 * This file defines everything a designer can express: resources, the
 * activities that produce/consume them, progression tracks, an upgrade tree,
 * a model of the player, and the power/difficulty curves the simulation
 * compares against each other.
 *
 * ARCHITECTURAL RULE — the `Value` seam
 * =====================================
 * Every ECONOMY AMOUNT in this model (costs, rewards, durations, power
 * numbers, growth rates...) is a `Value`, never a raw `number`. Today a
 * `Value` can only be a constant, but it is a tagged union that will later
 * grow derived kinds (references, formulas, modifier stacks) WITHOUT any
 * change to the interfaces below or to the engine's call sites. The engine
 * turns a `Value` into a number in exactly one place: `resolveValue()` in
 * src/engine/resolve.ts.
 *
 * STRUCTURAL numbers (level indices, session counts, sim length, RNG seed,
 * activity weights) stay plain `number`s on purpose — they describe the shape
 * of the simulation, not amounts inside the game economy, so they will never
 * need to be derived or modified by in-game systems.
 */

/** Identifies a {@link Resource} (e.g. `'xp'`, `'gold'`). */
export type ResourceId = string;
/** Identifies an {@link UpgradeNode} in the upgrade tree. */
export type NodeId = string;
/** Identifies a {@link ProgressionTrack}. */
export type TrackId = string;

/**
 * A `Value` is any amount inside the game economy.
 *
 * It is a tagged union so that later chunks can introduce DERIVED amounts
 * (an upgrade cost that scales with your level, a reward modified by an
 * owned meta-skill...) while every existing config and every engine call
 * site keeps working unchanged. Only `'constant'` exists today.
 */
export type Value =
  /** A fixed number the designer typed in directly. */
  | { kind: 'constant'; amount: number };
  // RESERVED for a future chunk (do NOT implement now; they slot into this
  // union and are evaluated inside resolveValue() — nowhere else):
  //   | { kind: 'ref'; valueId: string }              // reference another value
  //   | { kind: 'formula'; op: string; operands: Value[] }
  //   | { kind: 'modified'; base: Value; modifierIds: string[] }

/** Convenience constructor so configs read `constant(50)` instead of object literals. */
export const constant = (n: number): Value => ({ kind: 'constant', amount: n });

/**
 * A resource is anything the player accumulates or spends: experience,
 * currencies, crafting materials, regenerating energy.
 */
export interface Resource {
  /** Unique id other parts of the config use to refer to this resource. */
  id: ResourceId;
  /** Display name shown to the designer (and eventually in the UI). */
  name: string;
  /**
   * Broad category of the resource, used by health-flag heuristics:
   * - `'xp'`: accumulates forever and gates progression levels (never spent).
   * - `'currency'`: earned and spent on costs (upgrade nodes, sinks).
   * - `'material'`: like currency but usually earned from specific activities.
   * - `'energy'`: a budget that limits how much the player can do.
   */
  kind: 'xp' | 'currency' | 'material' | 'energy';
  /** How much of this resource the player has at minute zero. */
  startingAmount: Value;
}

/**
 * A quantity of one specific resource. The building block for everything
 * that grants or charges resources: activity sources/sinks, level
 * requirements and rewards, upgrade costs.
 */
export interface ResourceDelta {
  /** Which resource this delta touches. */
  resource: ResourceId;
  /** How much of it. Whether this is gained or spent depends on where the delta appears. */
  amount: Value;
}

/**
 * Something the player spends session time doing: clear a room, run a
 * dungeon, craft an item. Activities are the faucets (sources) and drains
 * (sinks) of the economy.
 */
export interface Activity {
  /** Unique id, referenced by {@link PlayerModel.activityWeights}. */
  id: string;
  /** Display name (e.g. "Clear a room"). */
  name: string;
  /** How many real-world minutes one performance of this activity takes. */
  durationMinutes: Value;
  /** Resources GRANTED each time the activity completes (the faucet side). */
  sources: ResourceDelta[];
  /**
   * Resources CHARGED to perform the activity (the drain side, e.g. an
   * entry fee or energy cost). If the player can't afford the sinks, the
   * simulated player won't pick this activity.
   */
  sinks: ResourceDelta[];
}

/**
 * One rung of a progression track — "reach level N".
 */
export interface ProgressionLevel {
  /** The level number the player reaches when the requirement is met. */
  level: number;
  /**
   * The threshold to reach this level: the player must be HOLDING at least
   * this much of the given resource. It is a cumulative threshold (like an
   * XP bar), NOT a payment — the resource is not consumed on level-up.
   */
  requirement: ResourceDelta;
  /** Resources granted the moment this level is reached (level-up bonus). */
  rewards: ResourceDelta[];
}

/**
 * An ordered ladder of levels driven by a resource — a character level
 * ladder, a battle pass, a mastery track. Levels are climbed sequentially:
 * the player is at the highest level whose requirement (and all requirements
 * below it) is met.
 */
export interface ProgressionTrack {
  /** Unique id, referenced by {@link PowerModel.mainTrackId}. */
  id: TrackId;
  /** Display name (e.g. "Character Level"). */
  name: string;
  /** The rungs of the ladder, in ascending level order. */
  levels: ProgressionLevel[];
}

/**
 * A purchasable node in the upgrade tree — a meta-skill, talent, or
 * permanent unlock the player buys with resources.
 */
export interface UpgradeNode {
  /** Unique id, referenced by other nodes' prerequisites. */
  id: NodeId;
  /** Display name (e.g. "Berserker Rage"). */
  name: string;
  /** Resources charged to buy this node. All deltas must be paid together. */
  cost: ResourceDelta[];
  /** Node ids that must already be owned before this node can be bought. */
  prerequisites: NodeId[];
  /** How much this node adds to player power once owned (see {@link PowerModel}). */
  powerValue: Value;
}

/**
 * A statistical model of how the simulated player behaves. These are
 * STRUCTURAL numbers (they describe the player's habits, not in-game
 * amounts), so they stay plain `number`s.
 */
export interface PlayerModel {
  /** Length of one play session in real-world minutes. */
  sessionMinutes: number;
  /** How many sessions the player plays per week. */
  sessionsPerWeek: number;
  /**
   * Relative preference for each activity, keyed by activity id. An activity
   * with weight 4 is picked ~4x as often as one with weight 1. Activities
   * with no entry (or weight 0) are never played.
   */
  activityWeights: Record<string, number>;
  /**
   * How the player spends on the upgrade tree:
   * - `'greedy_cheapest'`: always buys the cheapest affordable node immediately.
   * - `'save_for_biggest'`: hoards until the most expensive reachable node is affordable.
   * - `'balanced'`: buys cheap nodes but always keeps a reserve in hand.
   */
  spendStrategy: 'greedy_cheapest' | 'save_for_biggest' | 'balanced';
}

/**
 * How player power is computed from progression state:
 *
 *   player power = basePower + level * powerPerLevel + sum(owned nodes' powerValue)
 *
 * "Power" is an abstract combat-effectiveness score whose only job is to be
 * compared against the difficulty curve.
 */
export interface PowerModel {
  /** Power of a fresh level-1 player with no upgrades. */
  basePower: Value;
  /** Flat power gained per level on the main track. */
  powerPerLevel: Value;
  /** Which progression track's level feeds the power formula (the "character level"). */
  mainTrackId: TrackId;
}

/**
 * How enemy/content difficulty grows over the simulated timeline. The
 * simulation plots this against player power to reveal walls (enemies
 * outpace the player) or trivialization (the player outpaces enemies).
 */
export interface DifficultyModel {
  /**
   * What drives the growth axis `x`:
   * - `'playerLevel'`: x = player level - 1 (difficulty chases the player's level).
   * - `'elapsedTime'`: x = elapsed playtime in HOURS (difficulty chases the clock).
   */
  scalesWith: 'playerLevel' | 'elapsedTime';
  /** Enemy power at the start of the game (x = 0). */
  basePower: Value;
  /**
   * Shape of the growth curve:
   * - `'linear'`:      enemyPower = basePower + growthRate * x
   * - `'exponential'`: enemyPower = basePower * (1 + growthRate)^x
   */
  growthType: 'linear' | 'exponential';
  /**
   * Steepness of the curve. For `'linear'` this is flat power added per unit
   * of x; for `'exponential'` it is the fractional growth per unit of x
   * (0.15 = +15% per level/hour).
   */
  growthRate: Value;
}

/**
 * The complete definition of one game system — everything the simulation
 * needs to run a virtual player through the economy.
 */
export interface SystemConfig {
  /** Display name for this configuration (e.g. "Roguelike meta loop v2"). */
  name: string;
  /** Every resource that exists in the economy. */
  resources: Resource[];
  /** Everything the player can spend session time on. */
  activities: Activity[];
  /** All progression tracks (the one named by power.mainTrackId drives player level). */
  tracks: ProgressionTrack[];
  /** All purchasable upgrade nodes and their prerequisite structure. */
  upgradeTree: UpgradeNode[];
  /** Behavioural model of the simulated player. */
  player: PlayerModel;
  /** How player power is derived from progression state. */
  power: PowerModel;
  /** How enemy difficulty grows over the timeline. */
  difficulty: DifficultyModel;
  /** How many weeks of play to simulate. */
  simWeeks: number;
  /** RNG seed — the same config with the same seed always simulates identically. */
  seed: number;
}
