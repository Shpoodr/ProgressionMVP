import { describe, expect, test } from 'vitest';
import { roguelikeExample } from '../examples/exampleConfig.ts';
import { constant } from '../model/types.ts';
import type { SystemConfig } from '../model/types.ts';
import { simulate } from './simulate.ts';

describe('simulate(roguelikeExample)', () => {
  const result = simulate(roguelikeExample);

  test('runs without error and produces a non-empty snapshot series', () => {
    expect(result.snapshots.length).toBeGreaterThan(1);
    expect(result.summary.totalPlaytimeMinutes).toBeGreaterThan(0);
  });

  test('the player levels up (finalLevel > 1)', () => {
    expect(result.summary.finalLevel).toBeGreaterThan(1);
    // timeToLevel agrees with the summary.
    const reached = Object.keys(result.timeToLevel).map(Number);
    expect(Math.max(...reached)).toBe(result.summary.finalLevel);
  });

  test('player and enemy power are populated in every snapshot', () => {
    for (const snap of result.snapshots) {
      expect(snap.playerPower).toBeGreaterThan(0);
      expect(snap.enemyPower).toBeGreaterThan(0);
      expect(Number.isFinite(snap.playerPower)).toBe(true);
      expect(Number.isFinite(snap.enemyPower)).toBe(true);
    }
  });

  test('elapsedMinutes is monotonically non-decreasing', () => {
    for (let i = 1; i < result.snapshots.length; i++) {
      expect(result.snapshots[i].elapsedMinutes).toBeGreaterThanOrEqual(
        result.snapshots[i - 1].elapsedMinutes,
      );
    }
  });

  test('resources never go negative', () => {
    for (const snap of result.snapshots) {
      for (const [id, amount] of Object.entries(snap.resources)) {
        expect(amount, `${id} at minute ${snap.elapsedMinutes}`).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('level and owned-node count never decrease', () => {
    for (let i = 1; i < result.snapshots.length; i++) {
      expect(result.snapshots[i].level).toBeGreaterThanOrEqual(
        result.snapshots[i - 1].level,
      );
      expect(result.snapshots[i].ownedNodeCount).toBeGreaterThanOrEqual(
        result.snapshots[i - 1].ownedNodeCount,
      );
    }
  });

  test('level-up times are non-decreasing as levels ascend', () => {
    const ups = Object.entries(result.timeToLevel)
      .map(([lv, at]) => ({ level: Number(lv), at }))
      .sort((a, b) => a.level - b.level);
    for (let i = 1; i < ups.length; i++) {
      expect(ups[i].at).toBeGreaterThanOrEqual(ups[i - 1].at);
    }
  });

  test('is deterministic: the same config and seed reproduce the identical result', () => {
    expect(simulate(roguelikeExample)).toEqual(result);
  });

  test('the example produces an interesting curve: a sustained difficulty wall', () => {
    // The example is tuned so exponential enemy scaling overtakes the
    // player's ~linear power growth mid-game (acceptance criterion 4).
    expect(result.flags.some((f) => f.type === 'difficulty_wall')).toBe(true);
    // And the capstone upgrade is priced out of the simulated window.
    expect(result.flags.some((f) => f.type === 'economy_starvation')).toBe(true);
  });

  test('the player buys upgrade nodes over the run', () => {
    const last = result.snapshots[result.snapshots.length - 1];
    expect(last.ownedNodeCount).toBeGreaterThan(0);
  });
});

describe('simulate edge behaviour', () => {
  /** Tiny config: one activity whose sink the player can never afford. */
  function unaffordableSinkConfig(): SystemConfig {
    return {
      name: 'starved',
      resources: [
        { id: 'gold', name: 'Gold', kind: 'currency', startingAmount: constant(5) },
      ],
      activities: [
        {
          id: 'toll_road',
          name: 'Toll road',
          durationMinutes: constant(10),
          sources: [],
          sinks: [{ resource: 'gold', amount: constant(10) }], // costs more than we have
        },
      ],
      tracks: [{ id: 'main', name: 'Main', levels: [] }],
      upgradeTree: [],
      player: {
        sessionMinutes: 30,
        sessionsPerWeek: 2,
        activityWeights: { toll_road: 1 },
        spendStrategy: 'greedy_cheapest',
      },
      power: { basePower: constant(100), powerPerLevel: constant(10), mainTrackId: 'main' },
      difficulty: {
        scalesWith: 'elapsedTime',
        basePower: constant(100),
        growthType: 'linear',
        growthRate: constant(1),
      },
      simWeeks: 1,
      seed: 7,
    };
  }

  test('an unaffordable sink is skipped: no time passes, nothing goes negative', () => {
    const result = simulate(unaffordableSinkConfig());
    expect(result.summary.totalPlaytimeMinutes).toBe(0);
    for (const snap of result.snapshots) {
      expect(snap.resources['gold']).toBe(5);
    }
  });

  test('an affordable sink is paid: resources decrease but never below zero', () => {
    const config = unaffordableSinkConfig();
    config.resources[0].startingAmount = constant(25); // afford exactly two tolls
    const result = simulate(config);
    const last = result.snapshots[result.snapshots.length - 1];
    expect(last.resources['gold']).toBe(5); // 25 - 10 - 10, third toll unaffordable
    expect(result.summary.totalPlaytimeMinutes).toBe(20);
  });
});
