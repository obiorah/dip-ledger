import { describe, expect, it } from 'vitest';
import {
  channelsFor,
  NOTIFICATION_RULES,
  NOTIFICATION_TYPES,
  notificationText,
} from './notifications.js';

describe('notifications', () => {
  it('NOT-02 a type keeps its default channels until the person chooses', () => {
    expect(channelsFor('meter_anomaly', [])).toEqual(['in_app']);
    expect(
      channelsFor('meter_anomaly', [
        { type: 'meter_anomaly', channel: 'in_app', enabled: false },
        { type: 'meter_anomaly', channel: 'email', enabled: true },
        { type: 'long_shift', channel: 'email', enabled: false },
      ]),
    ).toEqual(['email']);
  });

  it('NOT-02 approvals can not be turned off for email', () => {
    const off = (type: string) => [
      { type, channel: 'email', enabled: false },
      { type, channel: 'in_app', enabled: false },
      { type, channel: 'push', enabled: false },
    ];
    expect(channelsFor('approval_requested', off('approval_requested'))).toEqual(['email']);
    expect(channelsFor('approval_decided', off('approval_decided'))).toEqual(['email']);
    expect(channelsFor('variance_above_tier2', off('variance_above_tier2'))).toEqual([]);
  });

  it('NOT-01 NOT-02 approvals and large variances are pushed too, until the person turns that off', () => {
    expect(NOTIFICATION_TYPES.filter((type) => channelsFor(type, []).includes('push'))).toEqual([
      'approval_requested',
      'approval_decided',
      'variance_above_tier2',
    ]);
    expect(
      channelsFor('approval_requested', [
        { type: 'approval_requested', channel: 'push', enabled: false },
      ]),
    ).toEqual(['in_app', 'email']);
  });

  it('NOT-05 the title and body hold no amounts and no names; the detail does', () => {
    const params = {
      station: 'Ikeja',
      person: 'Musa Ibrahim',
      varianceKobo: '-685025',
      decidedBy: 'Tunde Bakare',
      comment: 'Coins were missing',
      nozzle: 'Pump 1 A',
      meter: '1400.00',
      previousMeter: '1350.00',
    };
    for (const type of NOTIFICATION_TYPES)
      for (const decision of ['approve', 'reject'] as const) {
        const { title, body, detail } = notificationText(type, { ...params, decision });
        const pushed = `${title} ${body}`;
        expect(pushed).not.toMatch(/Musa|Tunde|6,850|Coins|1400/);
        expect(pushed).toContain('Ikeja');
        expect(detail).not.toBe('');
        expect(NOTIFICATION_RULES[type].name).not.toBe('');
      }
    expect(notificationText('approval_requested', params).detail).toBe(
      'Musa Ibrahim’s shift is short by ₦6,850.25.',
    );
    expect(notificationText('approval_decided', { ...params, decision: 'reject' }).detail).toBe(
      'Musa Ibrahim’s shift is short by ₦6,850.25. Tunde Bakare wrote: Coins were missing',
    );
  });

  it('SHF-14 a closing refused for its meter says why', () => {
    const text = notificationText('meter_anomaly', {
      refusal: 'The closing meter of Pump 1 A is below its opening meter.',
    });
    expect(text.title).toBe('Closing meter below opening');
    expect(text.detail).toContain('Pump 1 A');
  });
});
