import { describe, expect, it } from 'vitest';
import { appVersionSupported } from './app-version.js';

describe('DEV-12 minimum supported app version', () => {
  it.each([
    ['0.2.0', '0.2.0', true],
    ['0.2.1', '0.2.0', true],
    ['0.1.9', '0.2.0', false],
    ['1.0.0', '0.9.9', true],
    // By number, not by letter: 10 is after 9.
    ['0.10.0', '0.9.0', true],
    ['0.9.0', '0.10.0', false],
  ])('DEV-12 %s against a minimum of %s: %s', (version, minimum, supported) => {
    expect(appVersionSupported(version, minimum)).toBe(supported);
  });

  it('DEV-12 supports every build while there is no minimum', () => {
    expect(appVersionSupported('0.0.1', null)).toBe(true);
    expect(appVersionSupported(null, null)).toBe(true);
  });

  it('DEV-12 a build that sends no readable version is too old', () => {
    for (const version of [null, undefined, '', 'abc', '1.2', '1.2.3-beta']) {
      expect(appVersionSupported(version, '0.0.1')).toBe(false);
    }
  });

  it('DEV-12 refuses a minimum that is not a version', () => {
    expect(() => appVersionSupported('1.0.0', 'latest')).toThrow('Not a version');
  });
});
