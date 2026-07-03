/**
 * Simulation engine core (chunk 2).
 *
 * Runs a virtual player (described by config.player) through the economy for
 * `simWeeks` weeks and records a Snapshot after every session, then derives
 * pacing/health flags from the recorded series.
 *
 * Deterministic: the same config (including `seed`) always produces the
 * identical result.
 *
 * ARCHITECTURAL RULE: every economy amount is read through `resolveValue()`
 * from ./resolve.ts — never by touching a Value's fields. That single
 * chokepoint is where the future interlinking system (refs, formulas,
 * modifiers) will plug in without changing anything in this file's call
 * sites.
 */
import type {
  Activity,
  NodeId,
  ResourceDelta,
  ResourceId,
  SystemConfig,
  UpgradeNode,
  Value,
} from '../model/types.ts';
import { resolveValue } from './resolve.ts';
import type { EvalContext } from './resolve.ts';

/** The world state recorded after each session (plus one at minute zero). */
export interface Snapshot {
  /** Total simulated playtime when the snapshot was taken, in minutes. */
  elapsedMinutes: number;
  /** Holdings of every resource at this moment. */
  resources: Record<ResourceId, number>;
  /** Player level on the main progression track. */
  level: number;
  /** Player power (base + level scaling + owned upgrade nodes). */
  playerPower: number;
  /** Enemy power from the DifficultyModel at this moment. */
  enemyPower: number;
  /** How many upgrade nodes the player owns. */
  ownedNodeCount: number;
}

export type HealthFlagType =
  | 'level_wall'
  | 'trivialized'
  | 'economy_inflation'
  | 'economy_starvation'
  | 'difficulty_wall'
  | 'difficulty_trivialized';

/** A pacing/health problem detected in the simulated run. */
export interface HealthFlag {
  type: HealthFlagType;
  severity: 'info' | 'warn';
  message: string;
  /** Where on the timeline the problem shows up (when it has a location). */
  atMinutes?: number;
}

export interface SimulationResult {
  /** One snapshot at minute zero, then one after every session. */
  snapshots: Snapshot[];
  /** For each level reached, the playtime minute at which it was reached. */
  timeToLevel: Record<number, number>;
  /** Pacing/health problems detected across the run. */
  flags: HealthFlag[];
  summary: {
    finalLevel: number;
    totalPlaytimeMinutes: number;
  };
}

// ---------------------------------------------------------------------------
// Health-flag heuristics. All thresholds are judgment calls, chosen to catch
// clearly-broken pacing without firing on healthy curves; tune freely.
// ---------------------------------------------------------------------------
/** A level-up gap > 3x the median gap reads as a wall. */
const LEVEL_WALL_GAP_FACTOR = 3;
/** "Early game" for the trivialized check = first 10% of playtime... */
const TRIVIAL_EARLY_FRACTION = 0.1;
/** ...in which reaching >= 50% of the track's levels is far too fast. */
const TRIVIAL_LEVEL_FRACTION = 0.5;
/** Final holdings > 2x everything the upgrade tree can absorb = inflation. */
const INFLATION_FACTOR = 2;
/** Enemy must exceed player by 5% to count toward a difficulty wall. */
const WALL_POWER_MARGIN = 1.05;
/** Player must exceed enemy by 50% to count toward trivialization. */
const TRIVIAL_POWER_MARGIN = 1.5;
/** A power gap sustained over >= 20% of consecutive snapshots is flagged. */
const SUSTAINED_FRACTION = 0.2;

/**
 * mulberry32 — tiny deterministic PRNG. Same seed, same sequence, so
 * simulation results are reproducible across runs and machines.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Weighted random pick among activities (weights come from the PlayerModel). */
function weightedPick(
  candidates: Activity[],
  weights: Record<string, number>,
  rng: () => number,
): Activity {
  let total = 0;
  for (const a of candidates) total += weights[a.id] ?? 0;
  let roll = rng() * total;
  for (const a of candidates) {
    roll -= weights[a.id] ?? 0;
    if (roll <= 0) return a;
  }
  return candidates[candidates.length - 1]; // float-rounding safety net
}

/**
 * Simulate one virtual player through the configured economy.
 * The config should pass validateConfig() first; the engine does not re-check.
 */
export function simulate(config: SystemConfig): SimulationResult {
  const rng = mulberry32(config.seed);

  // --- mutable world state ------------------------------------------------
  const resources: Record<ResourceId, number> = {};
  const owned = new Set<NodeId>();
  let level = 1; // convention: every player starts at level 1 (see types.ts)
  let playerPower = 0;
  let elapsedMinutes = 0;

  /** Fresh EvalContext view of the current state, for resolveValue calls. */
  const ctx = (): EvalContext => ({
    resources,
    level,
    playerPower,
    elapsedMinutes,
  });

  for (const res of config.resources) {
    resources[res.id] = resolveValue(res.startingAmount, ctx());
  }

  // The main track drives `level`; other tracks are inert until a later
  // chunk gives them their own effects.
  const mainTrack = config.tracks.find(
    (t) => t.id === config.power.mainTrackId,
  );
  const trackLevels = mainTrack
    ? [...mainTrack.levels].sort((a, b) => a.level - b.level)
    : [];

  const timeToLevel: Record<number, number> = {};

  // --- resource helpers (every amount goes through resolveValue) -----------
  const amountOf = (id: ResourceId): number => resources[id] ?? 0;

  /** Total per resource across a delta list (a list may repeat a resource). */
  const aggregate = (deltas: ResourceDelta[]): Map<ResourceId, number> => {
    const totals = new Map<ResourceId, number>();
    for (const d of deltas) {
      totals.set(
        d.resource,
        (totals.get(d.resource) ?? 0) + resolveValue(d.amount, ctx()),
      );
    }
    return totals;
  };

  const canAfford = (deltas: ResourceDelta[]): boolean => {
    for (const [id, total] of aggregate(deltas)) {
      if (amountOf(id) < total) return false;
    }
    return true;
  };

  const pay = (deltas: ResourceDelta[]): void => {
    for (const [id, total] of aggregate(deltas)) {
      resources[id] = amountOf(id) - total;
    }
  };

  const grant = (deltas: ResourceDelta[]): void => {
    for (const [id, total] of aggregate(deltas)) {
      resources[id] = amountOf(id) + total;
    }
  };

  // --- upgrade tree / spend strategy ---------------------------------------
  /**
   * A node's "price tag" for strategy comparisons: the plain sum of its cost
   * amounts across resources. Naive when costs mix resources, but fine as a
   * ranking heuristic.
   */
  const priceTag = (node: UpgradeNode): number => {
    let sum = 0;
    for (const c of node.cost) sum += resolveValue(c.amount, ctx());
    return sum;
  };

  /** Nodes that are not owned and whose prerequisites are all owned. */
  const purchasable = (): UpgradeNode[] =>
    config.upgradeTree.filter(
      (n) => !owned.has(n.id) && n.prerequisites.every((p) => owned.has(p)),
    );

  const buy = (node: UpgradeNode): void => {
    pay(node.cost);
    owned.add(node.id);
  };

  /** Buy nodes according to the player's spend strategy until it declines. */
  const runSpendStrategy = (): void => {
    const strategy = config.player.spendStrategy;
    for (;;) {
      const candidates = purchasable();
      if (candidates.length === 0) return;

      if (strategy === 'save_for_biggest') {
        // Hoard toward the most expensive reachable node; buy nothing else.
        const target = candidates.reduce((a, b) =>
          priceTag(b) > priceTag(a) ? b : a,
        );
        if (!canAfford(target.cost)) return;
        buy(target);
      } else {
        const affordable = candidates.filter((n) => canAfford(n.cost));
        if (affordable.length === 0) return;
        const cheapest = affordable.reduce((a, b) =>
          priceTag(b) < priceTag(a) ? b : a,
        );
        if (strategy === 'balanced') {
          // Keep a reserve: only buy when every spent resource retains at
          // least as much as was spent (i.e. never spend over half).
          const keepsReserve = [...aggregate(cheapest.cost)].every(
            ([id, amt]) => amountOf(id) - amt >= amt,
          );
          if (!keepsReserve) return;
        }
        buy(cheapest);
      }
    }
  };

  // --- progression ----------------------------------------------------------
  /**
   * Climb the main track. Levels are sequential: stop at the first unmet
   * requirement (a player cannot skip a rung even if a later rung's
   * requirement happens to be met).
   */
  const applyLevelUps = (): void => {
    for (const lv of trackLevels) {
      if (lv.level <= level) continue;
      const needed = resolveValue(lv.requirement.amount, ctx());
      if (amountOf(lv.requirement.resource) < needed) break;
      level = lv.level;
      timeToLevel[lv.level] = elapsedMinutes;
      grant(lv.rewards);
    }
  };

  // --- power curves ----------------------------------------------------------
  /** player power = basePower + level * powerPerLevel + sum(owned nodes' powerValue) */
  const computePlayerPower = (): number => {
    let nodePower = 0;
    for (const node of config.upgradeTree) {
      if (owned.has(node.id)) nodePower += resolveValue(node.powerValue, ctx());
    }
    return (
      resolveValue(config.power.basePower, ctx()) +
      level * resolveValue(config.power.powerPerLevel, ctx()) +
      nodePower
    );
  };

  const computeEnemyPower = (): number => {
    const d = config.difficulty;
    const base = resolveValue(d.basePower, ctx());
    const rate = resolveValue(d.growthRate, ctx());
    // Growth axis: levels above 1, or hours of playtime (see DifficultyModel).
    const x = d.scalesWith === 'playerLevel' ? level - 1 : elapsedMinutes / 60;
    return d.growthType === 'linear'
      ? base + rate * x
      : base * Math.pow(1 + rate, x);
  };

  const takeSnapshot = (): Snapshot => ({
    elapsedMinutes,
    resources: { ...resources },
    level,
    playerPower,
    enemyPower: computeEnemyPower(),
    ownedNodeCount: owned.size,
  });

  // --- main loop: one iteration per session ---------------------------------
  playerPower = computePlayerPower();
  const snapshots: Snapshot[] = [takeSnapshot()]; // minute-zero baseline

  const totalSessions = config.simWeeks * config.player.sessionsPerWeek;
  for (let s = 0; s < totalSessions; s++) {
    // Fill the session with activities picked by weight. An activity is
    // playable only if it has weight, fits in the remaining session time,
    // and its sinks are affordable — unaffordable/oversized activities are
    // filtered out at selection so the session can never stall on them.
    let minutesLeft = config.player.sessionMinutes;
    for (;;) {
      const playable = config.activities.filter((a) => {
        if ((config.player.activityWeights[a.id] ?? 0) <= 0) return false;
        const duration = resolveValue(a.durationMinutes, ctx());
        return duration > 0 && duration <= minutesLeft && canAfford(a.sinks);
      });
      if (playable.length === 0) break;

      const picked = weightedPick(playable, config.player.activityWeights, rng);
      const duration = resolveValue(picked.durationMinutes, ctx());
      pay(picked.sinks);
      grant(picked.sources);
      minutesLeft -= duration;
      elapsedMinutes += duration;
    }

    runSpendStrategy();
    applyLevelUps();
    playerPower = computePlayerPower();
    snapshots.push(takeSnapshot());
  }

  const flags = computeHealthFlags({
    config,
    snapshots,
    timeToLevel,
    owned,
    trackLevelCount: trackLevels.length,
    // Post-run flag math resolves amounts against the final state.
    resolveAmount: (v: Value) => resolveValue(v, ctx()),
  });

  return {
    snapshots,
    timeToLevel,
    flags,
    summary: { finalLevel: level, totalPlaytimeMinutes: elapsedMinutes },
  };
}

// ---------------------------------------------------------------------------
// Health flags — post-run analysis of the snapshot series.
// ---------------------------------------------------------------------------
function computeHealthFlags(args: {
  config: SystemConfig;
  snapshots: Snapshot[];
  timeToLevel: Record<number, number>;
  owned: Set<NodeId>;
  trackLevelCount: number;
  resolveAmount: (v: Value) => number;
}): HealthFlag[] {
  const { config, snapshots, timeToLevel, owned, trackLevelCount, resolveAmount } =
    args;
  const flags: HealthFlag[] = [];
  const last = snapshots[snapshots.length - 1];
  const totalMinutes = last.elapsedMinutes;

  // --- level pacing: walls and trivialization -------------------------------
  const levelUps = Object.entries(timeToLevel)
    .map(([lv, at]) => ({ level: Number(lv), atMinutes: at }))
    .sort((a, b) => a.level - b.level);

  if (levelUps.length >= 4) {
    // Gaps between consecutive level-ups (first gap measured from minute 0).
    const gaps: { gap: number; level: number; atMinutes: number }[] = [];
    let prevAt = 0;
    for (const up of levelUps) {
      gaps.push({ gap: up.atMinutes - prevAt, level: up.level, atMinutes: up.atMinutes });
      prevAt = up.atMinutes;
    }
    const sorted = gaps.map((g) => g.gap).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (median > 0) {
      const spike = gaps.find((g) => g.gap > LEVEL_WALL_GAP_FACTOR * median);
      if (spike) {
        flags.push({
          type: 'level_wall',
          severity: 'warn',
          atMinutes: spike.atMinutes,
          message: `Reaching level ${spike.level} took ${Math.round(spike.gap)} min — over ${LEVEL_WALL_GAP_FACTOR}x the median level-up gap of ${Math.round(median)} min.`,
        });
      }
      // Stalled at the end: a long flat stretch with the track unfinished.
      const lastUp = levelUps[levelUps.length - 1];
      if (
        levelUps.length < trackLevelCount &&
        totalMinutes - lastUp.atMinutes > LEVEL_WALL_GAP_FACTOR * median
      ) {
        flags.push({
          type: 'level_wall',
          severity: 'info',
          atMinutes: lastUp.atMinutes,
          message: `No level-up in the final ${Math.round(totalMinutes - lastUp.atMinutes)} min (stuck at level ${lastUp.level} with the track unfinished).`,
        });
      }
    }
  }

  if (trackLevelCount > 0 && totalMinutes > 0) {
    const earlyCutoff = totalMinutes * TRIVIAL_EARLY_FRACTION;
    const earlyLevelUps = levelUps.filter((u) => u.atMinutes <= earlyCutoff).length;
    if (earlyLevelUps >= Math.ceil(trackLevelCount * TRIVIAL_LEVEL_FRACTION)) {
      flags.push({
        type: 'trivialized',
        severity: 'warn',
        atMinutes: earlyCutoff,
        message: `${earlyLevelUps} of ${trackLevelCount} levels were reached within the first ${Math.round(TRIVIAL_EARLY_FRACTION * 100)}% of playtime — the track trivializes early.`,
      });
    }
  }

  // --- economy: inflation and starvation -------------------------------------
  // Total upgrade-tree demand per resource — everything the economy can absorb.
  const demand = new Map<ResourceId, number>();
  for (const node of config.upgradeTree) {
    for (const c of node.cost) {
      demand.set(c.resource, (demand.get(c.resource) ?? 0) + resolveAmount(c.amount));
    }
  }
  // "Spendable" resources appear in some cost or sink. Threshold-only
  // resources like XP grow forever by design and are exempt from inflation.
  const spendable = new Set<ResourceId>(demand.keys());
  for (const a of config.activities) {
    for (const s of a.sinks) spendable.add(s.resource);
  }
  for (const res of config.resources) {
    if (!spendable.has(res.id)) continue;
    const finalAmount = last.resources[res.id] ?? 0;
    const totalDemand = demand.get(res.id) ?? 0;
    if (finalAmount > INFLATION_FACTOR * Math.max(totalDemand, 1)) {
      flags.push({
        type: 'economy_inflation',
        severity: 'warn',
        message: `${res.name} ends at ${Math.round(finalAmount)} — more than ${INFLATION_FACTOR}x everything the upgrade tree can absorb (${Math.round(totalDemand)}). It grows without a sink.`,
      });
    }
  }

  // Starvation: an unowned node whose cost exceeded the player's PEAK
  // holdings at every point in the run was never affordable in the window.
  const peak = new Map<ResourceId, number>();
  for (const snap of snapshots) {
    for (const [id, amt] of Object.entries(snap.resources)) {
      if (amt > (peak.get(id) ?? 0)) peak.set(id, amt);
    }
  }
  for (const node of config.upgradeTree) {
    if (owned.has(node.id)) continue;
    const neverAffordable = node.cost.some(
      (c) => (peak.get(c.resource) ?? 0) < resolveAmount(c.amount),
    );
    if (neverAffordable) {
      flags.push({
        type: 'economy_starvation',
        severity: 'warn',
        message: `"${node.name}" was never affordable within the ${config.simWeeks}-week window — its cost exceeds the player's peak holdings.`,
      });
    }
  }

  // --- difficulty: sustained walls / trivialization ---------------------------
  /** Longest run of consecutive snapshots satisfying `pred`. */
  const longestStretch = (
    pred: (s: Snapshot) => boolean,
  ): { length: number; startAtMinutes: number } => {
    let best = 0;
    let bestStart = 0;
    let current = 0;
    let currentStart = 0;
    for (const snap of snapshots) {
      if (pred(snap)) {
        if (current === 0) currentStart = snap.elapsedMinutes;
        current++;
        if (current > best) {
          best = current;
          bestStart = currentStart;
        }
      } else {
        current = 0;
      }
    }
    return { length: best, startAtMinutes: bestStart };
  };

  const wall = longestStretch(
    (s) => s.enemyPower > s.playerPower * WALL_POWER_MARGIN,
  );
  if (wall.length >= snapshots.length * SUSTAINED_FRACTION) {
    flags.push({
      type: 'difficulty_wall',
      severity: 'warn',
      atMinutes: wall.startAtMinutes,
      message: `Enemy power exceeds player power for ${wall.length} consecutive sessions starting at minute ${Math.round(wall.startAtMinutes)} — a sustained difficulty wall.`,
    });
  }

  const trivial = longestStretch(
    (s) => s.playerPower > s.enemyPower * TRIVIAL_POWER_MARGIN,
  );
  if (trivial.length >= snapshots.length * SUSTAINED_FRACTION) {
    flags.push({
      type: 'difficulty_trivialized',
      severity: 'info',
      atMinutes: trivial.startAtMinutes,
      message: `Player power exceeds enemy power by over ${Math.round((TRIVIAL_POWER_MARGIN - 1) * 100)}% for ${trivial.length} consecutive sessions starting at minute ${Math.round(trivial.startAtMinutes)} — content trivializes.`,
    });
  }

  return flags;
}
