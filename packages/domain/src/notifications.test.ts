import { describe, expect, it } from 'vitest';
import {
  channelsFor,
  NOTIFICATION_RULES,
  NOTIFICATION_TYPES,
  notificationText,
} from './notifications.js';

describe('notifications', () => {
  it('NOT-02 a type keeps its default channels until the person chooses, and the inbox is always on', () => {
    expect(channelsFor('meter_anomaly', [])).toEqual(['in_app', 'push']);
    expect(
      channelsFor('meter_anomaly', [
        { type: 'meter_anomaly', channel: 'in_app', enabled: false },
        { type: 'meter_anomaly', channel: 'push', enabled: false },
        { type: 'meter_anomaly', channel: 'email', enabled: true },
        { type: 'long_shift', channel: 'email', enabled: false },
      ]),
    ).toEqual(['in_app', 'email']);
  });

  it('NOT-02 email can not be turned off for an approval to give; everything else but the inbox can', () => {
    const off = (type: string) => [
      { type, channel: 'email', enabled: false },
      { type, channel: 'in_app', enabled: false },
      { type, channel: 'push', enabled: false },
    ];
    for (const type of NOTIFICATION_TYPES)
      expect(channelsFor(type, off(type)), type).toEqual(
        type === 'approval_requested' ? ['in_app', 'email'] : ['in_app'],
      );
  });

  it('NOT-02 SHF-14 push starts on for every type, email for approvals and large variances', () => {
    expect(NOTIFICATION_TYPES.filter((type) => !channelsFor(type, []).includes('push'))).toEqual(
      [],
    );
    expect(NOTIFICATION_TYPES.filter((type) => channelsFor(type, []).includes('email'))).toEqual([
      'approval_requested',
      'variance_above_tier2',
    ]);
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
    // RPT-01 Needs you: readings as the station reads them, with thousands and one decimal.
    expect(
      notificationText('meter_anomaly', { ...params, meter: '1012.50', previousMeter: '1000' })
        .detail,
    ).toBe('Pump 1 A opened at 1,012.5; its last reading was 1,000.0.');
  });

  it('NOT-02 DEV-09 a held record says it is one', () => {
    const text = notificationText('approval_requested', {
      station: 'Ikeja',
      person: 'Musa Ibrahim',
      record: 'held',
    });
    expect(text).toEqual({
      title: 'Held record to approve',
      body: 'A record from a device at Ikeja waits for your decision.',
      detail: 'Musa Ibrahim made it.',
    });
  });
});
