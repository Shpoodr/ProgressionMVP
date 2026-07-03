/**
 * resolveValue — THE extensibility chokepoint of the engine.
 *
 * Every `Value` in the model becomes a concrete number by passing through
 * this one function. This is the seam where the future interlinking system
 * plugs in: when `Value` grows derived kinds ('ref', 'formula', 'modified'),
 * they are evaluated HERE — recursively, against the EvalContext — and no
 * other file changes.
 *
 * HARD RULE for all engine (and future UI) code: NEVER read a Value's fields
 * directly (`value.amount`, `value.kind === 'constant' ? ... : ...`). Always
 * call `resolveValue(value, ctx)`. Any code that peeks inside a Value would
 * silently break the moment derived kinds exist. (The one sanctioned
 * exception is static validation, which inspects Value structure by design
 * because it runs without a simulation context.)
 */
import type { ResourceId, Value } from '../model/types.ts';

/**
 * A snapshot of simulation state that derived Values will be evaluated
 * against. The 'constant' kind ignores it, but it is threaded through every
 * call today so that call sites are already correct when derived kinds
 * arrive — e.g. a 'ref' Value will look up resources, a difficulty formula
 * may read playerPower or elapsedMinutes.
 */
export interface EvalContext {
  /** Current holdings of every resource, keyed by resource id. */
  resources: Record<ResourceId, number>;
  /** Current level on the main progression track. */
  level: number;
  /** Player power as of the last recomputation. */
  playerPower: number;
  /** Total simulated playtime so far, in minutes. */
  elapsedMinutes: number;
}

/**
 * Evaluate a `Value` to a concrete number in the given context.
 *
 * Currently only `'constant'` exists, so this just returns the stored
 * amount. ALL future derived Value kinds (ref / formula / modified) must be
 * handled by adding cases to this switch — nowhere else.
 */
export function resolveValue(value: Value, ctx: EvalContext): number {
  // `ctx` is unused by 'constant' but is part of the permanent signature:
  // every derived kind will evaluate against it.
  void ctx;

  switch (value.kind) {
    case 'constant':
      return value.amount;

    default:
      // Runtime guard for malformed data (e.g. a config loaded from JSON
      // with an unknown kind). Compile-time exhaustiveness is enforced by
      // the tripwire below this function.
      throw new Error(
        `resolveValue: unhandled Value kind: ${JSON.stringify(value)}`,
      );
  }
}

// ---------------------------------------------------------------------------
// Compile-time exhaustiveness tripwire.
//
// When the Value union gains a new kind ('ref', 'formula', 'modified', ...),
// `Value['kind']` stops extending HandledKinds, AllKindsHandled collapses to
// `never`, and the assignment below becomes a type error — forcing whoever
// adds the kind to also handle it in the switch above and extend HandledKinds.
// (The usual `const x: never = value` default-clause trick doesn't work while
// the union has a single member, because TypeScript only performs
// discriminant narrowing on true multi-member unions.)
// ---------------------------------------------------------------------------
type HandledKinds = 'constant';
type AllKindsHandled = [Value['kind']] extends [HandledKinds] ? true : never;
const allKindsHandled: AllKindsHandled = true;
void allKindsHandled;
