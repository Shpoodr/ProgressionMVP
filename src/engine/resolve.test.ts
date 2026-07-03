import { expect, test } from 'vitest';
import { constant } from '../model/types.ts';
import type { Value } from '../model/types.ts';
import { resolveValue } from './resolve.ts';
import type { EvalContext } from './resolve.ts';

const ctx: EvalContext = {
  resources: {},
  level: 1,
  playerPower: 0,
  elapsedMinutes: 0,
};

test('resolves a constant Value to its amount', () => {
  expect(resolveValue(constant(42), ctx)).toBe(42);
  expect(resolveValue({ kind: 'constant', amount: 7.5 }, ctx)).toBe(7.5);
});

test('constants pass through zero and negative amounts unchanged', () => {
  expect(resolveValue(constant(0), ctx)).toBe(0);
  expect(resolveValue(constant(-3), ctx)).toBe(-3);
});

test('a constant ignores the evaluation context', () => {
  const richCtx: EvalContext = {
    resources: { gold: 999 },
    level: 50,
    playerPower: 12345,
    elapsedMinutes: 60000,
  };
  expect(resolveValue(constant(5), richCtx)).toBe(5);
});

test('throws on an unknown Value kind (malformed data guard)', () => {
  // Future kinds like 'ref' are not implemented yet; simulate malformed
  // data (e.g. hand-edited JSON) sneaking past the type system.
  const bogus = { kind: 'ref', valueId: 'x' } as unknown as Value;
  expect(() => resolveValue(bogus, ctx)).toThrow(/unhandled Value kind/);
});
