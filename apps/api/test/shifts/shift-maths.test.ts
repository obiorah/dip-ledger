import { describe, expect, it } from 'vitest';
import { SHIFT_EXAMPLES, workShiftExample } from '@dip-ledger/domain/shift-examples';

describe('shift maths in the API', () => {
  it.each(SHIFT_EXAMPLES)('SHF-16 worked example: $name', (example) => {
    const { actual, expected } = workShiftExample(example);
    expect(actual).toEqual(expected);
  });
});
