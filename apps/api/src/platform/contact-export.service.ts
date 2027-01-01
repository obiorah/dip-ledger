import { Inject, Injectable } from '@nestjs/common';
import type { ConsoleDatabase } from '@dip-ledger/db';
import { csvCell, lagosDate, ROLE_NAMES, showPhone } from '@dip-ledger/domain';
import type { ContactExportInput, PlatformContact } from '@dip-ledger/contracts';
import { writeXlsx } from '../setup/spreadsheet.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';
import { PlatformReader } from './platform-reader.js';

const HEADINGS = [
  'Business',
  'Plan',
  'Status',
  'Name',
  'Role',
  'Stations',
  'Email',
  'Phone for calls (not checked)',
  'WhatsApp (not checked)',
  'Offers',
  'Answered on',
];
const OFFERS = { yes: 'Yes', no: 'No', unanswered: 'Not answered, so no' };

const line = (contact: PlatformContact) => [
  contact.tenantName,
  contact.plan,
  contact.status.replaceAll('_', ' '),
  contact.name,
  contact.roles.map((role) => ROLE_NAMES[role]).join(', '),
  contact.stations.join('; '),
  contact.email ?? '',
  contact.phone ? showPhone(contact.phone) : '',
  contact.whatsapp ? showPhone(contact.whatsapp) : '',
  OFFERS[contact.offers],
  contact.offersAt ? lagosDate(new Date(contact.offersAt)) : '',
];

/** ADM-02, NFR-08: the contacts as a file. What it was made for decides who is in it, and the log keeps both. */
@Injectable()
export class ContactExportService {
  constructor(
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    private readonly reader: PlatformReader,
  ) {}

  async file(admin: PlatformAdmin, input: ContactExportInput): Promise<Uint8Array> {
    const { purpose, format, ...filters } = input;
    const fitting = await this.reader.contactsFor(filters);
    const people =
      purpose === 'marketing' ? fitting.filter(({ offers }) => offers === 'yes') : fitting;
    // No file without its entry, and no number in the entry.
    await this.database!.tx((tx) =>
      logAdmin(tx, admin, {
        action: 'contacts.exported',
        entityType: 'contacts',
        after: { purpose, format, lines: people.length, ...filters },
      }),
    );
    const rows = [HEADINGS, ...people.map(line)];
    return format === 'xlsx'
      ? writeXlsx([{ name: 'Contacts', rows, width: 24 }])
      : Buffer.from(`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
  }
}
