import { describe, expect, test } from 'vitest';
import { roguelikeExample } from '../examples/exampleConfig.ts';
import { constant } from './types.ts';
import type { SystemConfig } from './types.ts';
import { validateConfig } from './validate.ts';

/** A minimal config that passes every validation rule; tests break one rule at a time. */
function makeConfig(): SystemConfig {
  return {
    name: 'test system',
    resources: [
      { id: 'gold', name: 'Gold', kind: 'currency', startingAmount: constant(0) },
      { id: 'xp', name: 'XP', kind: 'xp', startingAmount: constant(0) },
    ],
    activities: [
      {
        id: 'quest',
        name: 'Quest',
        durationMinutes: constant(10),
        sources: [{ resource: 'gold', amount: constant(5) }],
        sinks: [{ resource: 'gold', amount: constant(1) }],
      },
    ],
    tracks: [
      {
        id: 'main',
        name: 'Main track',
        levels: [
          { level: 2, requirement: { resource: 'xp', amount: constant(100) }, rewards: [{ resource: 'gold', amount: constant(5) }] },
          { level: 3, requirement: { resource: 'xp', amount: constant(200) }, rewards: [] },
        ],
      },
    ],
    upgradeTree: [
      { id: 'a', name: 'A', cost: [{ resource: 'gold', amount: constant(10) }], prerequisites: [], powerValue: constant(5) },
      { id: 'b', name: 'B', cost: [{ resource: 'gold', amount: constant(20) }], prerequisites: ['a'], powerValue: constant(10) },
    ],
    player: {
      sessionMinutes: 30,
      sessionsPerWeek: 3,
      activityWeights: { quest: 1 },
      spendStrategy: 'greedy_cheapest',
    },
    power: { basePower: constant(100), powerPerLevel: constant(10), mainTrackId: 'main' },
    difficulty: {
      scalesWith: 'playerLevel',
      basePower: constant(100),
      growthType: 'linear',
      growthRate: constant(10),
    },
    simWeeks: 2,
    seed: 1,
  };
}

test('a well-formed config produces zero errors', () => {
  expect(validateConfig(makeConfig())).toEqual([]);
});

test('the worked example (roguelikeExample) produces zero errors', () => {
  expect(validateConfig(roguelikeExample)).toEqual([]);
});

describe('unknown resource references', () => {
  test('activity source referencing a missing resource fails', () => {
    const config = makeConfig();
    config.activities[0].sources[0].resource = 'nope';
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('activities[0].sources[0]');
    expect(errors[0].message).toContain('nope');
  });

  test('activity sink referencing a missing resource fails', () => {
    const config = makeConfig();
    config.activities[0].sinks[0].resource = 'nope';
    expect(validateConfig(config)).toHaveLength(1);
  });

  test('level requirement referencing a missing resource fails', () => {
    const config = makeConfig();
    config.tracks[0].levels[0].requirement.resource = 'nope';
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('tracks[0].levels[0].requirement');
  });

  test('level reward referencing a missing resource fails', () => {
    const config = makeConfig();
    config.tracks[0].levels[0].rewards[0].resource = 'nope';
    expect(validateConfig(config)).toHaveLength(1);
  });

  test('upgrade cost referencing a missing resource fails', () => {
    const config = makeConfig();
    config.upgradeTree[0].cost[0].resource = 'nope';
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('upgradeTree[0].cost[0]');
  });
});

describe('upgrade tree prerequisites', () => {
  test('a prerequisite chain of existing nodes passes', () => {
    expect(validateConfig(makeConfig())).toEqual([]);
  });

  test('prerequisite referencing a missing node fails', () => {
    const config = makeConfig();
    config.upgradeTree[1].prerequisites = ['ghost'];
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('ghost');
  });

  test('circular prerequisites are detected', () => {
    const config = makeConfig();
    config.upgradeTree[0].prerequisites = ['b']; // a -> b and b -> a
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('circular');
  });

  test('a longer cycle is detected and reported once', () => {
    const config = makeConfig();
    config.upgradeTree.push({
      id: 'c',
      name: 'C',
      cost: [{ resource: 'gold', amount: constant(30) }],
      prerequisites: ['b'],
      powerValue: constant(1),
    });
    config.upgradeTree[0].prerequisites = ['c']; // a -> c -> b -> a
    const errors = validateConfig(config);
    expect(errors.filter((e) => e.message.includes('circular'))).toHaveLength(1);
  });

  test('a self-referencing node is a cycle', () => {
    const config = makeConfig();
    config.upgradeTree[0].prerequisites = ['a'];
    expect(validateConfig(config).some((e) => e.message.includes('circular'))).toBe(true);
  });
});

describe('activity weights', () => {
  test('weights keyed by real activities pass', () => {
    expect(validateConfig(makeConfig())).toEqual([]);
  });

  test('weight referencing a missing activity fails', () => {
    const config = makeConfig();
    config.player.activityWeights = { quest: 1, raiding: 2 };
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('player.activityWeights.raiding');
  });
});

describe('main track reference', () => {
  test('an existing mainTrackId passes', () => {
    expect(validateConfig(makeConfig())).toEqual([]);
  });

  test('a missing mainTrackId fails', () => {
    const config = makeConfig();
    config.power.mainTrackId = 'ghost_track';
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('power.mainTrackId');
  });
});

describe('progression level ordering', () => {
  test('strictly ascending levels pass', () => {
    expect(validateConfig(makeConfig())).toEqual([]);
  });

  test('duplicate level numbers fail', () => {
    const config = makeConfig();
    config.tracks[0].levels[1].level = 2; // 2, 2
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('duplicate');
  });

  test('descending level numbers fail', () => {
    const config = makeConfig();
    config.tracks[0].levels = [
      { level: 3, requirement: { resource: 'xp', amount: constant(200) }, rewards: [] },
      { level: 2, requirement: { resource: 'xp', amount: constant(100) }, rewards: [] },
    ];
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('ascending');
  });
});

describe('negative amounts where nonsensical', () => {
  test('non-negative costs, durations and requirements pass', () => {
    expect(validateConfig(makeConfig())).toEqual([]);
  });

  test('negative upgrade cost fails', () => {
    const config = makeConfig();
    config.upgradeTree[0].cost[0].amount = constant(-10);
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('negative');
  });

  test('negative activity duration fails', () => {
    const config = makeConfig();
    config.activities[0].durationMinutes = constant(-5);
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('activities[0].durationMinutes');
  });

  test('negative activity sink fails', () => {
    const config = makeConfig();
    config.activities[0].sinks[0].amount = constant(-1);
    expect(validateConfig(config)).toHaveLength(1);
  });

  test('negative level requirement fails', () => {
    const config = makeConfig();
    config.tracks[0].levels[0].requirement.amount = constant(-100);
    const errors = validateConfig(config);
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('tracks[0].levels[0].requirement');
  });

  test('negative source amounts are allowed (not a cost)', () => {
    // A negative source is unusual but not flagged by this rule; only
    // costs, sinks, durations and requirements are checked.
    const config = makeConfig();
    config.activities[0].sources[0].amount = constant(-5);
    expect(validateConfig(config)).toEqual([]);
  });
});
