/**
 * Static validation of a SystemConfig (chunk 1).
 *
 * Pure function, no side effects: returns a list of problems (empty = valid).
 * This runs BEFORE simulation, without an EvalContext, so it is the one
 * sanctioned place that may inspect a Value's structure directly (it can
 * only reason about 'constant' amounts statically; derived kinds will be
 * checked for referential integrity here in a future chunk).
 */
import type { NodeId, ResourceDelta, SystemConfig } from './types.ts';

/** One problem found in a config. `path` points into the config structure. */
export interface ValidationError {
  /** Where in the config the problem is, e.g. `upgradeTree[2].cost[0]`. */
  path: string;
  /** Human-readable description of what is wrong. */
  message: string;
}

/**
 * Validate a config. Returns all problems found; an empty array means the
 * config is safe to hand to the simulation engine.
 */
export function validateConfig(config: SystemConfig): ValidationError[] {
  const errors: ValidationError[] = [];

  const resourceIds = new Set(config.resources.map((r) => r.id));
  const activityIds = new Set(config.activities.map((a) => a.id));
  const nodeIds = new Set(config.upgradeTree.map((n) => n.id));
  const trackIds = new Set(config.tracks.map((t) => t.id));

  /**
   * Check one ResourceDelta: the resource must exist, and where an amount is
   * a payment/threshold (costs, sinks, requirements) a negative constant is
   * nonsensical and flagged.
   */
  const checkDelta = (
    delta: ResourceDelta,
    path: string,
    negativeIsNonsense: boolean,
  ): void => {
    if (!resourceIds.has(delta.resource)) {
      errors.push({
        path,
        message: `references unknown resource "${delta.resource}"`,
      });
    }
    if (
      negativeIsNonsense &&
      delta.amount.kind === 'constant' &&
      delta.amount.amount < 0
    ) {
      errors.push({
        path,
        message: `has a negative amount (${delta.amount.amount}); costs, sinks and requirements must be >= 0`,
      });
    }
  };

  // --- activities: resource references, negative durations/sinks ---
  config.activities.forEach((activity, i) => {
    const base = `activities[${i}]`;
    if (
      activity.durationMinutes.kind === 'constant' &&
      activity.durationMinutes.amount < 0
    ) {
      errors.push({
        path: `${base}.durationMinutes`,
        message: `has a negative duration (${activity.durationMinutes.amount})`,
      });
    }
    activity.sources.forEach((d, j) =>
      checkDelta(d, `${base}.sources[${j}]`, false),
    );
    activity.sinks.forEach((d, j) =>
      checkDelta(d, `${base}.sinks[${j}]`, true),
    );
  });

  // --- tracks: resource references, negative requirements, level ordering ---
  config.tracks.forEach((track, i) => {
    const base = `tracks[${i}]`;
    track.levels.forEach((lv, j) => {
      checkDelta(lv.requirement, `${base}.levels[${j}].requirement`, true);
      lv.rewards.forEach((d, k) =>
        checkDelta(d, `${base}.levels[${j}].rewards[${k}]`, false),
      );
    });
    for (let j = 1; j < track.levels.length; j++) {
      const prev = track.levels[j - 1].level;
      const cur = track.levels[j].level;
      if (cur === prev) {
        errors.push({
          path: `${base}.levels[${j}]`,
          message: `duplicate level number ${cur}`,
        });
      } else if (cur < prev) {
        errors.push({
          path: `${base}.levels[${j}]`,
          message: `level numbers must be strictly ascending (${cur} appears after ${prev})`,
        });
      }
    }
  });

  // --- upgrade tree: resource references, negative costs, prerequisites ---
  config.upgradeTree.forEach((node, i) => {
    const base = `upgradeTree[${i}]`;
    node.cost.forEach((d, j) => checkDelta(d, `${base}.cost[${j}]`, true));
    node.prerequisites.forEach((p, j) => {
      if (!nodeIds.has(p)) {
        errors.push({
          path: `${base}.prerequisites[${j}]`,
          message: `references unknown node "${p}"`,
        });
      }
    });
  });

  // --- upgrade tree: circular prerequisite chains (DFS cycle detection) ---
  const nodesById = new Map(config.upgradeTree.map((n) => [n.id, n]));
  const state = new Map<NodeId, 'visiting' | 'done'>();
  const reportedCycles = new Set<string>();
  const visit = (id: NodeId, stack: NodeId[]): void => {
    state.set(id, 'visiting');
    stack.push(id);
    for (const prereq of nodesById.get(id)?.prerequisites ?? []) {
      if (!nodesById.has(prereq)) continue; // unknown ids already reported above
      const s = state.get(prereq);
      if (s === 'visiting') {
        // Found a back-edge: the cycle is the stack from `prereq` onwards.
        const cycle = stack.slice(stack.indexOf(prereq));
        const key = [...cycle].sort().join('>'); // report each cycle only once
        if (!reportedCycles.has(key)) {
          reportedCycles.add(key);
          errors.push({
            path: 'upgradeTree',
            message: `circular prerequisites: ${[...cycle, prereq].join(' -> ')}`,
          });
        }
      } else if (s === undefined) {
        visit(prereq, stack);
      }
    }
    stack.pop();
    state.set(id, 'done');
  };
  for (const node of config.upgradeTree) {
    if (!state.has(node.id)) visit(node.id, []);
  }

  // --- player: activity weights must point at real activities ---
  for (const id of Object.keys(config.player.activityWeights)) {
    if (!activityIds.has(id)) {
      errors.push({
        path: `player.activityWeights.${id}`,
        message: `references unknown activity "${id}"`,
      });
    }
  }

  // --- power: the main track must exist ---
  if (!trackIds.has(config.power.mainTrackId)) {
    errors.push({
      path: 'power.mainTrackId',
      message: `references unknown track "${config.power.mainTrackId}"`,
    });
  }

  return errors;
}
