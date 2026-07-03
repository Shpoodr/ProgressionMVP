/**
 * Worked example: a roguelike META-PROGRESSION loop (chunk 1).
 *
 * PLACEHOLDER TUNING VALUES — replace with numbers from a real game to make
 * this meaningful.
 *
 * The player repeatedly runs the dungeon; the timeline is treated as ONE
 * continuous accumulation (per-run resets and temporary in-run upgrades are
 * a future feature). Runs feed two currencies:
 *   - XP drives the character level ladder,
 *   - Soul Shards buy permanent meta-skills in the upgrade tree.
 *
 * The tuning below is deliberately IMPERFECT so the simulation shows a story
 * a designer would react to: enemy power grows exponentially with player
 * level while player power grows roughly linearly, so the player is ahead in
 * the early game, gets overtaken mid-game, and faces a hard difficulty wall
 * in the endgame — where the capstone meta-skill also turns out to be
 * unaffordable within the simulated window.
 */
import { constant } from '../model/types.ts';
import type { ProgressionLevel, SystemConfig } from '../model/types.ts';

/** Resource ids, named once so typos are impossible. */
const XP = 'xp';
const SHARDS = 'soul_shards';

/**
 * Character levels 2..15 with a rising XP curve: each level's threshold is
 * ~35% above the previous (level N requires holding 100 * 1.35^(N-2) XP).
 * Level 1 is implicit — every player starts there.
 */
const characterLevels: ProgressionLevel[] = Array.from(
  { length: 14 },
  (_, i) => {
    const level = i + 2;
    return {
      level,
      requirement: {
        resource: XP,
        amount: constant(Math.round(100 * Math.pow(1.35, level - 2))),
      },
      // Small shard bonus on every level-up to make leveling feel rewarding.
      rewards: [{ resource: SHARDS, amount: constant(15) }],
    };
  },
);

export const roguelikeExample: SystemConfig = {
  name: 'Roguelike meta-progression (placeholder tuning)',

  resources: [
    {
      id: XP,
      name: 'XP',
      kind: 'xp',
      startingAmount: constant(0),
    },
    {
      id: SHARDS,
      name: 'Soul Shards',
      kind: 'currency',
      startingAmount: constant(0),
    },
  ],

  activities: [
    {
      // The bread-and-butter loop: quick, steady XP with a shard trickle.
      id: 'clear_room',
      name: 'Clear a room',
      durationMinutes: constant(5),
      sources: [
        { resource: XP, amount: constant(20) },
        { resource: SHARDS, amount: constant(5) },
      ],
      sinks: [],
    },
    {
      // Committing to finish a full run: slow XP but a big shard payout.
      id: 'finish_run',
      name: 'Finish a run',
      durationMinutes: constant(25),
      sources: [
        { resource: XP, amount: constant(10) },
        { resource: SHARDS, amount: constant(50) },
      ],
      sinks: [],
    },
  ],

  tracks: [
    {
      id: 'character_level',
      name: 'Character Level',
      levels: characterLevels,
    },
  ],

  upgradeTree: [
    // Two prerequisite chains that merge into one capstone:
    //   tough_skin -> sharp_claws -> berserker_rage \
    //                                                > ascendant_form
    //   tough_skin -> greedy_hands -> midas_touch   /
    {
      id: 'tough_skin',
      name: 'Tough Skin',
      cost: [{ resource: SHARDS, amount: constant(50) }],
      prerequisites: [],
      powerValue: constant(15),
    },
    {
      id: 'sharp_claws',
      name: 'Sharp Claws',
      cost: [{ resource: SHARDS, amount: constant(120) }],
      prerequisites: ['tough_skin'],
      powerValue: constant(25),
    },
    {
      id: 'greedy_hands',
      name: 'Greedy Hands',
      cost: [{ resource: SHARDS, amount: constant(250) }],
      prerequisites: ['tough_skin'],
      powerValue: constant(20),
    },
    {
      id: 'berserker_rage',
      name: 'Berserker Rage',
      cost: [{ resource: SHARDS, amount: constant(500) }],
      prerequisites: ['sharp_claws'],
      powerValue: constant(60),
    },
    {
      id: 'midas_touch',
      name: 'Midas Touch',
      cost: [{ resource: SHARDS, amount: constant(900) }],
      prerequisites: ['greedy_hands'],
      powerValue: constant(80),
    },
    {
      // Capstone — intentionally priced beyond what the simulated window
      // earns, so the run surfaces an economy_starvation flag.
      id: 'ascendant_form',
      name: 'Ascendant Form',
      cost: [{ resource: SHARDS, amount: constant(1500) }],
      prerequisites: ['berserker_rage', 'midas_touch'],
      powerValue: constant(120),
    },
  ],

  player: {
    sessionMinutes: 40,
    sessionsPerWeek: 5,
    // Mostly room-clearing, with the occasional committed full run.
    activityWeights: { clear_room: 4, finish_run: 1 },
    spendStrategy: 'greedy_cheapest',
  },

  power: {
    basePower: constant(100),
    powerPerLevel: constant(10),
    mainTrackId: 'character_level',
  },

  difficulty: {
    // Enemies scale with the player's level, exponentially: +14% per level.
    // Player power grows ~linearly, so enemies overtake mid-game and pull
    // away — the difficulty wall this example is tuned to demonstrate.
    scalesWith: 'playerLevel',
    basePower: constant(100),
    growthType: 'exponential',
    growthRate: constant(0.14),
  },

  simWeeks: 8,
  seed: 1337,
};
