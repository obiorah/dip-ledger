import { expect, it } from 'vitest';
import { rcText } from './rc-number.js';

it('BIL-07 an RC number is written once, however it was typed', () => {
  expect(['4711', 'RC 4711', 'RC4711', 'rc-4711', ' RC: 4711 ', 'BN 88'].map(rcText)).toEqual([
    'RC 4711',
    'RC 4711',
    'RC 4711',
    'RC 4711',
    'RC 4711',
    'BN 88',
  ]);
});
