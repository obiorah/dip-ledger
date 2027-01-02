import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AttentionItem, AuditEntry, Device, Invitation, StaffMember } from '../lib/api';
import { AttentionTable, DealtForm, DecisionForm, moreText } from '../components/attention';
import {
  auditFilters,
  auditLines,
  AuditPager,
  AuditTable,
  EMPTY_AUDIT_FORM,
} from '../components/audit';
import { BusinessChooser } from '../components/BusinessChooser';
import { clockText, DeviceTable, revokeDeviceQuestion } from '../components/devices';
import {
  deactivatePersonQuestion,
  InvitationTable,
  parseRoleChoice,
  revokeInvitationQuestion,
  roleChoices,
  roleLabel,
  StaffTable,
  StatusForm,
} from '../components/staff';
import { countInBoth, layouts } from './layouts';

const page = (...path: string[]) =>
  readFileSync(join(__dirname, '..', 'app', '(office)', ...path, 'page.tsx'), 'utf8');
/** The forms the setup wizard shares with the pages (ONB-03). */
const shared = (name: string) =>
  readFileSync(join(__dirname, '..', 'components', `${name}.tsx`), 'utf8');

const stations = [
  { id: 's-1', name: 'Main' },
  { id: 's-2', name: 'Airport Road' },
];
const stationName = (id: string | null) =>
  id === null ? 'All stations' : (stations.find((s) => s.id === id)?.name ?? '?');
const nothing = () => undefined;

describe('staff', () => {
  const staff: StaffMember[] = [
    {
      membershipId: 'm-1',
      userId: 'u-1',
      name: 'Ada Obi',
      email: 'ada@example.com',
      staffNumber: '0001',
      deactivatedAt: null,
      roles: [{ id: 'r-1', role: 'owner', stationId: null }],
    },
    {
      membershipId: 'm-2',
      userId: 'u-2',
      name: 'Musa Bello',
      email: null,
      staffNumber: '0003',
      deactivatedAt: '2026-12-15T09:00:00Z',
      roles: [{ id: 'r-2', role: 'pump_attendant', stationId: 's-2' }],
    },
  ];

  it('ROLE-01 lists each person with their roles per station and their status', () => {
    const html = renderToStaticMarkup(
      <StaffTable staff={staff} stationName={stationName} selectedId={null} onSelect={nothing} />,
    );
    expect(html).toContain('Owner (company-wide)');
    expect(html).toContain('Pump attendant at Airport Road');
    expect(html).toContain('0003');
    expect(html).toContain('Deactivated 15 Dec 2026, 10:00 am');
  });

  it('PLT-10 offers Reactivate for a deactivated person and Deactivate otherwise', () => {
    const form = (inactive: boolean) =>
      renderToStaticMarkup(
        <StatusForm inactive={inactive} reason="" onReason={nothing} onSubmit={nothing} />,
      );
    expect(form(true)).toContain('>Reactivate</button>');
    expect(form(true)).toContain('No new invitation is needed');
    // CTO decision, 18 Dec 2026: a reactivated person replaces their PIN, as after PLT-06.
    expect(form(true)).toContain('they must choose a new PIN');
    expect(form(true)).not.toContain('Deactivate');
    expect(form(false)).toContain('>Deactivate</button>');
    expect(form(false)).not.toContain('Reactivate');
  });

  it('ROLE-03 offers each role only where the PRD allows it', () => {
    const labels = roleChoices(stations).map((choice) => choice.label);
    expect(labels).toContain('Owner (company-wide)');
    expect(labels).not.toContain('Owner at Main');
    expect(labels).toContain('Station manager at Main');
    expect(labels).not.toContain('Station manager (company-wide)');
    expect(labels).toContain('Accountant (company-wide)');
    expect(labels).toContain('Accountant at Airport Road');
    expect(parseRoleChoice('station_manager|s-1')).toEqual({
      role: 'station_manager',
      stationId: 's-1',
    });
    expect(parseRoleChoice('owner|')).toEqual({ role: 'owner', stationId: null });
    expect(parseRoleChoice('emperor|')).toBeNull();
    expect(roleLabel({ role: 'mart_cashier', stationId: 's-1' }, stationName)).toBe(
      'Mart cashier at Main',
    );
  });

  it('PLT-04 shows invitations, with revoke only while pending', () => {
    const invitations: Invitation[] = [
      {
        id: 'i-1',
        email: null,
        name: 'Chidi',
        roles: [{ role: 'pump_attendant', stationId: 's-1' }],
        by: 'code',
        status: 'pending',
        expiresAt: '2026-12-23T10:00:00Z',
        createdAt: '2026-12-16T10:00:00Z',
      },
      {
        id: 'i-2',
        email: 'ngozi@example.com',
        name: 'Ngozi',
        roles: [{ role: 'accountant', stationId: null }],
        by: 'email',
        status: 'accepted',
        expiresAt: '2026-12-23T10:00:00Z',
        createdAt: '2026-12-16T10:00:00Z',
      },
    ];
    const html = renderToStaticMarkup(
      <InvitationTable invitations={invitations} stationName={stationName} onRevoke={nothing} />,
    );
    expect(html).toContain('Pending');
    expect(html).toContain('Accepted');
    expect(countInBoth(html, />Revoke<\/button>/g)).toBe(1);
    expect(html).toContain('aria-label="Revoke the invitation for Chidi"');
  });

  it('ROLE-01 W113 a person stacked on a phone shows every column, and Manage says who', () => {
    const html = renderToStaticMarkup(
      <StaffTable staff={staff} stationName={stationName} selectedId="m-2" onSelect={nothing} />,
    );
    const { mob } = layouts(html);
    for (const label of ['Staff no.', 'Email', 'Roles', 'Status']) {
      expect(mob.match(new RegExp(`<dt class="muted">${label}</dt>`, 'g'))).toHaveLength(2);
    }
    expect(mob).toContain('ada@example.com');
    expect(mob).toContain('Pump attendant at Airport Road');
    expect(countInBoth(html, /aria-label="Manage Musa Bello" aria-expanded="true"/g)).toBe(1);
    expect(countInBoth(html, /aria-expanded="false"/g)).toBe(1);
  });

  it('PLT-10 W117 deactivating someone asks first, in the shared dialog; reactivating does not', () => {
    expect(deactivatePersonQuestion('Musa Bello')).toEqual({
      text: 'Deactivate Musa Bello? They are signed out everywhere now.',
      yes: 'Deactivate',
    });
    const source = page('staff');
    expect(source).not.toContain('window.confirm');
    expect(source).toContain('if (!(await ask(deactivatePersonQuestion(person.name)))) return;');
    expect(source.match(/ask\(/g)).toHaveLength(2);
  });

  it('PLT-04 W120 revoking an invitation asks first', () => {
    expect(revokeInvitationQuestion('Chidi')).toEqual({
      text: 'Revoke the invitation for Chidi? Its code or link stops working.',
      yes: 'Revoke',
    });
    expect(page('staff')).toContain('void ask(revokeInvitationQuestion(invitation.name)).then(');
  });

  it('PLT-04 DEV-01 W119 W122 a code shown once stays, with its QR code, until Done', () => {
    // The invite code replaces the form until Done; nothing else clears it.
    const staffPage = page('staff') + shared('InviteForm');
    expect(staffPage.match(/setCreated\(null\)/g)).toHaveLength(1);
    expect(staffPage).toContain('<QrCode value={created.code}');
    const devicesPage = page('devices') + shared('RegisterDevice');
    expect(devicesPage.match(/setCode\(null\)/g)).toHaveLength(1);
    expect(devicesPage).toContain('<QrCode value={code.qrPayload}');
    expect(devicesPage).not.toContain('window.confirm');
  });
});

describe('devices', () => {
  const devices: Device[] = [
    {
      id: 'd-1',
      name: 'Pump tablet',
      stationId: 's-1',
      stationName: 'Main',
      createdAt: '2026-12-16T08:00:00Z',
      revokedAt: null,
      lastSyncedAt: '2026-12-18T09:30:00Z',
      clockOffsetMs: 7 * 60_000,
      pendingUploads: 12,
      appVersion: '0.1.0',
      batteryPercent: 64,
    },
    {
      id: 'd-2',
      name: 'Old phone',
      stationId: 's-2',
      stationName: 'Airport Road',
      createdAt: '2026-12-01T08:00:00Z',
      revokedAt: '2026-12-10T08:00:00Z',
      lastSyncedAt: null,
      clockOffsetMs: null,
      pendingUploads: null,
      appVersion: null,
      batteryPercent: null,
    },
    {
      id: 'd-3',
      name: 'Other till',
      stationId: 's-2',
      stationName: 'Airport Road',
      createdAt: '2026-12-01T08:00:00Z',
      revokedAt: null,
      lastSyncedAt: '2026-12-18T09:00:00Z',
      clockOffsetMs: -20_000,
      pendingUploads: 0,
      appVersion: '0.1.0',
      batteryPercent: null,
    },
  ];

  it('DEV-10 shows pending uploads, app version and battery, or that they are not known', () => {
    const html = renderToStaticMarkup(
      <DeviceTable devices={devices} mayRevoke={() => false} onRevoke={nothing} />,
    );
    expect(html).toContain('<td>12</td><td>0.1.0</td><td>64%</td>');
    expect(html).toContain('<td>Not known</td><td>Not known</td><td>Not known</td>');
    // None waiting is not the same as not known; a device may not be able to tell its battery level.
    expect(html).toContain('<td>0</td><td>0.1.0</td><td>Not known</td>');
  });

  it('DEV-01 lists devices with revoke only where the user may revoke and the device is active', () => {
    const html = renderToStaticMarkup(
      <DeviceTable
        devices={devices}
        mayRevoke={(device) => device.stationId === 's-1'}
        onRevoke={nothing}
      />,
    );
    expect(html).toContain('Pump tablet');
    expect(html).toContain('Revoked 10 Dec 2026, 9:00 am');
    expect(countInBoth(html, />Revoke<\/button>/g)).toBe(1);
    expect(html).toContain('aria-label="Revoke Pump tablet"');
  });

  it('DEV-S3 shows when each device last synced', () => {
    const html = renderToStaticMarkup(
      <DeviceTable devices={devices} mayRevoke={() => false} onRevoke={nothing} />,
    );
    expect(html).toContain('18 Dec 2026, 10:30 am');
    expect(html).toContain('Never');
  });

  it('DEV-04 flags a device clock more than five minutes out', () => {
    expect(clockText(7 * 60_000)).toBe('7 min behind: set the time on the device');
    expect(clockText(-6 * 60_000)).toBe('6 min ahead: set the time on the device');
    expect(clockText(-20_000)).toBe('Correct');
    expect(clockText(5 * 60_000)).toBe('Correct');
    expect(clockText(null)).toBe('Not checked yet');
    const html = renderToStaticMarkup(
      <DeviceTable devices={devices} mayRevoke={() => false} onRevoke={nothing} />,
    );
    expect(
      countInBoth(
        html,
        /<strong class="error-text">7 min behind: set the time on the device<\/strong>/g,
      ),
    ).toBe(1);
  });

  it('DEV-01 W121 W123 the Register card offers a station and Get code, or says there is no station', () => {
    const source = page('devices') + shared('RegisterDevice');
    expect(source).toContain('<Card title="Register a device">');
    expect(source).toContain('There is no station you can register a device at.');
    expect(source).toContain("can(me, 'device.register', station.id)");
  });

  it('DEV-S4 W125 revoking a device asks first, with its name', () => {
    expect(revokeDeviceQuestion('Pump tablet')).toEqual({
      text: 'Revoke Pump tablet? Anyone signed in on it is signed out now.',
      yes: 'Revoke',
    });
    expect(page('devices')).toContain(
      'if (!(await ask(revokeDeviceQuestion(device.name)))) return;',
    );
  });

  it('NFR-18 DEV-10 W124 a device stacked on a phone shows every column', () => {
    const html = renderToStaticMarkup(
      <DeviceTable devices={devices} mayRevoke={() => true} onRevoke={nothing} />,
    );
    const { mob } = layouts(html);
    for (const label of [
      'Station',
      'Registered',
      'Last synced',
      'Waiting to upload',
      'App version',
      'Battery',
      'Clock',
      'Status',
    ]) {
      expect(mob.match(new RegExp(`<dt class="muted">${label}</dt>`, 'g'))).toHaveLength(3);
    }
    expect(mob).toContain('<dd>12</dd>');
    expect(mob).toContain('<dd>64%</dd>');
    expect(mob).toContain('Not checked yet');
  });
});

describe('needs attention (DEV-09)', () => {
  const base: AttentionItem = {
    id: 'a-1',
    deviceId: 'd-1',
    deviceName: 'Pump tablet',
    stationId: 's-1',
    stationName: 'Main',
    table: 'shifts',
    recordId: 'rec-1',
    status: 'rejected',
    code: 'PERMISSION_DENIED',
    reason: 'Missing permission shift.close',
    createdBy: 'u-2',
    createdByName: 'Musa Bello',
    createdAt: '2026-12-18T08:00:00Z',
    receivedAt: '2026-12-18T09:00:00Z',
    fromRevokedDevice: false,
    data: { opening_meter_milli: '1250000' },
  };

  it('DEV-09 lists held and refused uploads with who made them, where and why', () => {
    const html = renderToStaticMarkup(
      <AttentionTable
        items={[
          base,
          {
            ...base,
            id: 'a-2',
            status: 'held',
            code: 'CREATOR_CHANGED',
            reason: 'Kept for a manager to approve.',
          },
          { ...base, id: 'a-3', status: 'held', fromRevokedDevice: true, createdByName: null },
        ]}
        mayDecide={() => true}
        onDecide={nothing}
      />,
    );
    expect(html).toContain('Refused');
    expect(html).toContain('Missing permission shift.close');
    expect(html).toContain('Held for approval');
    expect(html).toContain('Held: from a removed device');
    expect(html).toContain('Musa Bello');
    expect(html).toContain('Unknown');
    expect(html).toContain('18 Dec 2026, 10:00 am');
  });

  it('INV-10 an arrival that uploads after its transfer was taken back says so, with the reason', () => {
    const html = renderToStaticMarkup(
      <AttentionTable
        items={[
          {
            ...base,
            table: 'stock_transfer_arrivals',
            code: 'TRANSFER_TAKEN_BACK',
            reason: 'The sending station took this transfer back before its arrival was recorded.',
          },
        ]}
        mayDecide={() => true}
        onDecide={nothing}
      />,
    );
    expect(html).toContain('Arrived after it was taken back');
    expect(html).toContain('took this transfer back before its arrival was recorded');
  });

  it('DEV-09 offers approve and refuse on held records only, and shows what the record says', () => {
    const html = (item: AttentionItem, mayDecide = true) =>
      renderToStaticMarkup(
        <AttentionTable items={[item]} mayDecide={() => mayDecide} onDecide={nothing} />,
      );
    expect(html(base)).not.toContain('Approve');
    expect(html(base)).toContain('Opening meter milli: 1250000');
    const held = html({ ...base, status: 'held', code: 'CREATOR_CHANGED' });
    expect(held).toContain('>Approve</button>');
    expect(held).toContain('>Refuse</button>');
    // Without sync.attention.decide the same record is only shown.
    const looking = html({ ...base, status: 'held', code: 'CREATOR_CHANGED' }, false);
    expect(looking).toContain('Held for approval');
    expect(looking).not.toContain('<button');
  });

  it('SHF-03 shows a price-corrected sale to the manager, with both prices and no decision to make (ADR 0007)', () => {
    const html = renderToStaticMarkup(
      <AttentionTable
        items={[
          {
            ...base,
            table: 'fuel_sales',
            status: 'applied',
            code: 'PRICE_CORRECTED',
            reason: 'Price corrected: sold at ₦950.00, but ₦960.00 was in force then.',
          },
        ]}
        mayDecide={() => true}
        onDecide={nothing}
      />,
    );
    expect(html).toContain('Price corrected</td>');
    expect(html).toContain('sold at ₦950.00, but ₦960.00 was in force then');
    expect(html).not.toContain('<button');
  });

  it('DEV-09 offers Mark as dealt with on refused and flagged entries, never on held ones (CTO, 28 Dec)', () => {
    const html = (item: AttentionItem, mayDecide = true) =>
      renderToStaticMarkup(
        <AttentionTable
          items={[item]}
          mayDecide={() => mayDecide}
          onDecide={nothing}
          chosen={new Set(['a-1'])}
          onChoose={nothing}
          onDealt={nothing}
        />,
      );
    const refused = html(base);
    expect(refused).toContain('>Mark as dealt with</button>');
    expect(refused).toContain('type="checkbox"');
    expect(refused).toContain('checked=""');
    const flagged = html({ ...base, status: 'applied', code: 'PRICE_CORRECTED' });
    expect(flagged).toContain('>Mark as dealt with</button>');
    expect(html({ ...base, status: 'applied', code: 'RECORD_TIME' })).toContain('Check the time');
    const held = html({ ...base, status: 'held', code: 'CREATOR_CHANGED' });
    expect(held).not.toContain('Mark as dealt with');
    expect(held).not.toContain('type="checkbox"');
    // Without sync.attention.decide at its station, nothing to mark.
    expect(html(base, false)).not.toContain('<button');
  });

  it('DEV-09 the Dealt with view shows who marked it, when and the note', () => {
    const html = renderToStaticMarkup(
      <AttentionTable
        items={[
          {
            ...base,
            dealtWith: { byName: 'Ngozi Okafor', at: '2026-12-28T15:00:00Z', note: 'Re-entered' },
          },
        ]}
        mayDecide={() => true}
        onDecide={nothing}
        empty="Nothing has been marked as dealt with yet."
      />,
    );
    expect(html).toContain('Dealt with');
    expect(html).toContain('Ngozi Okafor, 28 Dec 2026, 4:00 pm');
    expect(html).toContain('Re-entered');
    expect(html).not.toContain('<button');
    expect(
      renderToStaticMarkup(
        <AttentionTable
          items={[]}
          mayDecide={() => true}
          onDecide={nothing}
          empty="Nothing has been marked as dealt with yet."
        />,
      ),
    ).toContain('Nothing has been marked as dealt with yet.');
  });

  it('DEV-09 marks one or several with an optional note, and says when there are more than 200', () => {
    const one = renderToStaticMarkup(<DealtForm count={1} onSubmit={nothing} onCancel={nothing} />);
    expect(one).toContain('Mark 1 entry as dealt with');
    expect(one).not.toContain('required=""');
    expect(
      renderToStaticMarkup(<DealtForm count={96} onSubmit={nothing} onCancel={nothing} />),
    ).toContain('Mark 96 entries as dealt with');
    expect(moreText(200, 312)).toBe(
      'Showing 200 of 312 open entries. Mark these as dealt with to see the rest.',
    );
  });

  it('DEV-09 needs a reason to refuse, not to approve', () => {
    const html = (decision: 'approve' | 'refuse') =>
      renderToStaticMarkup(
        <DecisionForm item={base} decision={decision} onSubmit={nothing} onCancel={nothing} />,
      );
    expect(html('refuse')).toContain('required=""');
    expect(html('approve')).not.toContain('required=""');
    expect(html('approve')).toContain('as made by Musa Bello');
  });

  it('DEV-09 W126 an upload stacked on a phone shows every column, with its decision buttons', () => {
    const html = renderToStaticMarkup(
      <AttentionTable
        items={[base, { ...base, id: 'a-2', status: 'held', code: 'CREATOR_CHANGED' }]}
        mayDecide={() => true}
        onDecide={nothing}
      />,
    );
    const { mob } = layouts(html);
    for (const label of [
      'Station',
      'Device',
      'Made by',
      'Made at',
      'Record',
      'What happened',
      'Reason',
    ]) {
      expect(mob.match(new RegExp(`<dt class="muted">${label}</dt>`, 'g'))).toHaveLength(2);
    }
    expect(countInBoth(html, />Approve<\/button>/g)).toBe(1);
    expect(countInBoth(html, />Refuse<\/button>/g)).toBe(1);
  });

  it('DEV-09 W128 W129 the decision is a card that names the record, with its reason box and Cancel', () => {
    const html = renderToStaticMarkup(
      <DecisionForm item={base} decision="refuse" onSubmit={nothing} onCancel={nothing} />,
    );
    expect(html).toContain('change-card');
    expect(html).toMatch(/<h2[^>]*>Refuse: .*Musa Bello/);
    expect(html).toContain('class="btn danger"');
    expect(html).toContain('>Cancel</button>');
  });

  it('DEV-09 says so when nothing needs attention', () => {
    expect(
      renderToStaticMarkup(<AttentionTable items={[]} mayDecide={() => true} onDecide={nothing} />),
    ).toContain('Nothing needs attention');
  });
});

describe('audit log', () => {
  it('PLT-13 turns the form into filters, with whole Lagos days', () => {
    expect(
      auditFilters({
        ...EMPTY_AUDIT_FORM,
        fromDay: '2026-12-01',
        toDay: '2026-12-16',
        action: 'device.revoke',
      }),
    ).toEqual({
      from: '2026-12-01T00:00:00+01:00',
      to: '2026-12-17T00:00:00+01:00',
      userId: undefined,
      stationId: undefined,
      action: 'device.revoke',
      entityType: undefined,
      entityId: undefined,
    });
  });

  it('PLT-13 shows who did what, where and when, with before and after', () => {
    const entries: AuditEntry[] = [
      {
        seq: '7',
        serverAt: '2026-12-16T09:15:00Z',
        deviceAt: null,
        userId: 'u-1',
        deviceId: null,
        stationId: 's-1',
        action: 'staff.pin_reset',
        entityType: 'membership',
        entityId: '0d5c8a1e-aaaa-4bbb-8ccc-123456789abc',
        before: null,
        after: { mustChangePin: true },
        reason: 'Forgot PIN',
      },
    ];
    const html = renderToStaticMarkup(
      <AuditTable entries={entries} userName={() => 'Ada Obi'} stationName={stationName} />,
    );
    // The words as read, without the spans that keep the date whole and let an action break.
    const text = html.replace(/<[^>]+>/g, '');
    expect(text).toContain('16 Dec 2026, 10:15 am');
    expect(html).toContain('Ada Obi');
    expect(html).toContain('Main');
    expect(text).toContain('staff.pin_reset');
    expect(html).toContain('membership 0d5c8a1e');
    expect(html).toContain('Must change PIN: Yes');
    expect(html).toContain('Forgot PIN');
  });
});

describe('audit log, stacked', () => {
  it('PLT-13 the audit log says how many match, with Newer and Older as in Price history', () => {
    const pager = (newer: string | null, older: string | null) =>
      renderToStaticMarkup(
        <AuditPager page={{ entries: [], total: 1200, newer, older }} onPage={() => undefined} />,
      );
    const first = pager(null, 'a~1');
    expect(first).toContain('1,200 in all');
    expect(first).toMatch(/<button type="button" class="btn alt" disabled="">Newer<\/button>/);
    expect(first).toMatch(/<button type="button" class="btn alt">Older<\/button>/);
    const last = pager('b~2', null);
    expect(last).toMatch(/<button type="button" class="btn alt">Newer<\/button>/);
    expect(last).toMatch(/<button type="button" class="btn alt" disabled="">Older<\/button>/);
  });

  it('PLT-13 W134 an entry stacked on a phone shows every column, a long action wraps; no match says so', () => {
    const entry: AuditEntry = {
      seq: '8',
      serverAt: '2026-12-16T09:15:00Z',
      deviceAt: null,
      userId: 'u-1',
      deviceId: null,
      stationId: 's-1',
      action: 'price.set',
      entityType: 'price',
      entityId: 'p-1',
      before: { price_kobo: '95000' },
      after: { price_kobo: '96000' },
      reason: null,
    };
    const html = renderToStaticMarkup(
      <AuditTable entries={[entry]} userName={() => 'Ada Obi'} stationName={stationName} />,
    );
    const { desk, mob } = layouts(html);
    for (const label of ['Who', 'Station', 'Action', 'Record', 'Before', 'After', 'Reason']) {
      expect(mob).toContain(`<dt class="muted">${label}</dt>`);
    }
    // An action breaks only after its dot; an empty Reason says None, muted, on a phone.
    expect(desk).toContain(
      '<span class="mono action-name"><span>price.<wbr/></span><span>set</span></span>',
    );
    expect(mob).toContain('<dt class="muted">Reason</dt><dd><span class="muted">None</span></dd>');
    expect(
      renderToStaticMarkup(
        <AuditTable entries={[]} userName={() => ''} stationName={stationName} />,
      ),
    ).toContain('No entries match.');
  });
});

describe('audit values', () => {
  it('PLT-13 before and after are read in words: no raw data and no "null"', () => {
    expect(
      auditLines({
        price_kobo: '95000',
        receiptFooter: null,
        active: true,
        volumeMilli: '1500',
        markedAt: '2026-12-16T09:15:00.000Z',
        station_id: '0d5c8a1e-0000-4000-8000-000000000001',
        channels: ['email', 'push'],
        tradingDay: '2027-01-02',
        status: 'pending_approval',
        lines: [{ name: 'Bread', qty_milli: '2000' }],
        plan: { name: 'Starter', limit: null },
      }),
    ).toEqual([
      'Price: ₦950.00',
      'Receipt footer: Not set',
      'Active: Yes',
      'Volume: 1.5',
      expect.stringMatching(/^Marked: 16 Dec 2026, 10:15\Wam$/),
      'Station ID: 0d5c8a1e',
      'Channels: email, push',
      'Trading day: Saturday 2 January 2027',
      'Status: pending approval',
      'Lines 1 name: Bread',
      'Lines 1 qty: 2',
      'Plan name: Starter',
      'Plan limit: Not set',
    ]);
    expect(auditLines(null)).toEqual([]);
    expect(auditLines('approved')).toEqual(['approved']);
  });

  it('PLT-13 a long entry shows its first lines and says how many more there are', () => {
    const after = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`field${i}`, i]));
    const html = renderToStaticMarkup(
      <AuditTable
        entries={[
          {
            seq: '1',
            serverAt: '2026-12-16T09:15:00Z',
            deviceAt: null,
            userId: null,
            deviceId: null,
            stationId: null,
            action: 'a.b',
            entityType: 'x',
            entityId: null,
            before: { a: null },
            after,
            reason: null,
          },
        ]}
        userName={() => ''}
        stationName={stationName}
      />,
    );
    expect(html).toContain('and 3 more, in the CSV file');
    expect(html).not.toMatch(/null|[{}]/);
  });
});

describe('audit columns', () => {
  it('PLT-13 NFR-16 the date takes two lines at most and an action breaks only after a dot or an underscore', () => {
    const entry: AuditEntry = {
      seq: '9',
      serverAt: '2026-12-22T18:38:00Z',
      deviceAt: null,
      userId: null,
      deviceId: null,
      stationId: null,
      action: 'device.registration_code.issued',
      entityType: 'device',
      entityId: 'd-1',
      before: null,
      after: { code: 'issued' },
      reason: null,
    };
    const html = renderToStaticMarkup(
      <AuditTable entries={[entry]} userName={() => ''} stationName={stationName} />,
    );
    const { desk, mob } = layouts(html);
    expect(desk).toMatch(
      /<span class="nowrap">22 Dec 2026,<\/span> <span class="nowrap">7:38\Wpm<\/span>/,
    );
    expect(desk).toContain(
      '<span class="mono action-name"><span>device.<wbr/></span><span>registration_<wbr/></span><span>code.<wbr/></span><span>issued</span></span>',
    );
    expect(mob).toContain('<dt class="muted">Before</dt><dd><span class="muted">None</span></dd>');
    const css = readFileSync(join(__dirname, '../app/globals.css'), 'utf8');
    expect(css).toMatch(/\.mono\.action-name \{\s*word-break: normal;/);
  });
});

describe('business chooser', () => {
  it('PLT-08 lists the businesses to choose from and says why it is asking', () => {
    const html = renderToStaticMarkup(
      <BusinessChooser
        businesses={[
          { id: 't-1', name: 'Kano Fuels', logo: null },
          { id: 't-2', name: 'Ibadan Oil', logo: null },
        ]}
        message="You can no longer open that business. Choose another."
        onChoose={nothing}
      />,
    );
    expect(html).toContain('Kano Fuels');
    expect(html).toContain('Ibadan Oil');
    expect(html).toContain('You can no longer open that business');
  });
});
