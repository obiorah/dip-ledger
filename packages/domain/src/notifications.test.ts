import { describe, expect, it } from 'vitest';
import {
  channelsFor,
  NOTIFICATION_RULES,
  NOTIFICATION_TYPES,
  notificationText,
  PUSH_FALLS_BACK_TO_EMAIL,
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

  it('NOT-02 email can not be turned off for an approval to give or a security notice; everything else but the inbox can', () => {
    const off = (type: string) => [
      { type, channel: 'email', enabled: false },
      { type, channel: 'in_app', enabled: false },
      { type, channel: 'push', enabled: false },
    ];
    for (const type of NOTIFICATION_TYPES)
      expect(channelsFor(type, off(type)), type).toEqual(
        // NOT-04: an owner who turns the daily summary off gets none at all.
        type === 'daily_summary'
          ? []
          : type === 'approval_requested' || type === 'security_notice'
            ? ['in_app', 'email']
            : ['in_app'],
      );
  });

  it('NOT-02 SHF-14 push starts on for every type, email for approvals and large variances', () => {
    expect(NOTIFICATION_TYPES.filter((type) => !channelsFor(type, []).includes('push'))).toEqual(
      [],
    );
    expect(NOTIFICATION_TYPES.filter((type) => channelsFor(type, []).includes('email'))).toEqual([
      'approval_requested',
      'variance_above_tier2',
      // BIL-05
      'trial_ending',
      'plan_payment_failed',
      'plan_read_only',
      // ADM-11
      'plan_extra_ending',
      'daily_summary',
      'security_notice',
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
      tank: 'Tank 1',
      tradingDay: '2026-12-16',
      stockMilli: '3200500',
      varianceMilli: '-120000',
      varianceBp: '45',
      toleranceBp: '50',
      shortMilli: '66000',
      unit: 'L',
      waybill: 'WB-20417',
      dip: 'opening' as const,
      tanks: 'Tank 1, Tank 2',
      device: 'Forecourt tablet',
      items: 'Milo 400g 2 short',
      figures: 'Fuel sales ₦6,850.25.',
    };
    for (const type of NOTIFICATION_TYPES)
      for (const decision of ['approve', 'reject'] as const) {
        const { title, body, detail } = notificationText(type, { ...params, decision });
        const pushed = `${title} ${body}`;
        expect(pushed).not.toMatch(/Musa|Tunde|6,850|Coins|1400|3,200|120\.0|66\.0|WB-20417/);
        // BIL-05: a notice about the plan is about the whole business, not one station.
        // NOT-04: so is the daily summary.
        if (!NOTIFICATION_RULES[type].needs) expect(pushed).toContain('Ikeja');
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

  it('INV-04 goods received above the order say so, without amounts', () => {
    const asked = notificationText('approval_requested', {
      station: 'Ikeja',
      person: 'Musa Ibrahim',
      record: 'goods_receipt',
    });
    expect(asked).toEqual({
      title: 'Goods received to approve',
      body: 'Goods received at Ikeja are more than was ordered and wait for your decision.',
      detail: 'Musa Ibrahim received them.',
    });
    expect(
      notificationText('approval_decided', {
        station: 'Ikeja',
        record: 'goods_receipt',
        decision: 'reject',
        decidedBy: 'Ada Obi',
        comment: 'Not ordered',
      }),
    ).toEqual({
      title: 'Goods received were rejected',
      body: 'Goods received at Ikeja were rejected and go back to the supplier.',
      detail: 'Ada Obi wrote: Not ordered',
    });
  });

  it('NOT-02 PLT-06 a person whose PIN was reset is told, and who did it only in the detail', () => {
    const text = notificationText('security_notice', { record: 'pin_reset', person: 'Ada Obi' });
    expect(text.title).toBe('Your PIN was reset');
    expect(text.body).not.toContain('Ada');
    expect(text.detail).toBe('It was Ada Obi.');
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

  it('NOT-03 WET-10 BR-WET-07 WET-02 the tank alerts say what they are about in the detail', () => {
    const tank = { station: 'Ikeja', tank: 'Tank 1', unit: 'L' };
    expect(notificationText('tank_low_level', { ...tank, stockMilli: '3200500' })).toEqual({
      title: 'Tank below low level',
      body: 'A tank at Ikeja is below its low-level alert.',
      detail: 'Tank 1 holds about 3,200.5 L by the books.',
    });
    expect(notificationText('tank_negative_stock', { ...tank, stockMilli: '-150000' }).detail).toBe(
      'Tank 1 is at -150.0 L by the books. Check that its deliveries and dips were all recorded.',
    );
    expect(
      notificationText('wetstock_variance', {
        ...tank,
        tradingDay: '2026-12-16',
        varianceMilli: '-120000',
        varianceBp: '-75',
        toleranceBp: '50',
      }).detail,
    ).toBe('Tank 1 on 2026-12-16: loss of 120.0 L (-0.75%; the limit is 0.5%).');
    expect(
      notificationText('delivery_short', { station: 'Ikeja', shortMilli: '66000', waybill: 'WB-1' })
        .detail,
    ).toBe('Waybill WB-1: 66.0 L short.');
    expect(
      notificationText('dip_missing', { station: 'Ikeja', dip: 'closing', tanks: 'Tank 2' }),
    ).toEqual({
      title: 'Closing dip missing',
      body: 'A tank at Ikeja has no closing dip yet, and the trading day ends in 30 minutes.',
      detail: 'Not dipped yet: Tank 2.',
    });
  });

  it('NOT-06 a failed push falls back to email for the approval types only', () => {
    expect(PUSH_FALLS_BACK_TO_EMAIL).toEqual(['approval_requested', 'variance_above_tier2']);
    for (const type of PUSH_FALLS_BACK_TO_EMAIL)
      expect(NOTIFICATION_RULES[type].forApprovers).toBe(true);
  });
});
