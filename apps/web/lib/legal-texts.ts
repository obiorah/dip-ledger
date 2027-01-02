import type { LegalDocument } from '@dip-ledger/domain';

/** A string is a paragraph; an array is a list. What stands in [square brackets] is still to be filled in. */
export interface LegalText {
  intro: string;
  sections: readonly { heading: string; text: readonly (string | readonly string[])[] }[];
}

const WHO = '[legal name of the company that runs Dip Ledger]';
const ADDRESS = '[legal address]';
const CONTACT = '[email address and phone number for questions about personal data]';
const LAW = 'the Nigeria Data Protection Act 2023';

/**
 * NFR-08. Drafts, to be checked by a lawyer: no section of the Act is named, as its text has not been read
 * at the source yet. A change to a text needs a new version in `packages/domain/src/legal.ts`.
 */
export const LEGAL_TEXTS: Record<LegalDocument, LegalText> = {
  privacy: {
    intro:
      'This notice says which personal data Dip Ledger keeps, why, who can see it and what you can ask of us.',
    sections: [
      {
        heading: 'Who we are',
        text: [
          `Dip Ledger is run by ${WHO}, ${ADDRESS}. Contact: ${CONTACT}.`,
          'For your own account we decide why and how your data is used. For the records a petrol station business keeps in Dip Ledger, the business decides, and we only work for it. If you work for such a business, or are its customer, ask the business first.',
        ],
      },
      {
        heading: 'What we keep',
        text: [
          [
            'Your account: name, email address, password (only in a form that cannot be read back), and the phone and WhatsApp numbers of owners and station managers.',
            'Staff of a business: name, staff number, role and station, a PIN (only in a form that cannot be read back), and the records they made: shifts, sales, readings, deliveries, expenses and approvals, with the time and the phone used.',
            'People named in the records of a business: for example a tanker driver, a witness of a cash count, a supplier, or the sender of a transfer on a bank statement.',
            'The phones registered for a station: a name, the version of the app and when it last synced.',
            'When you sign in on the web: the time, the internet address and the type of browser.',
            'Your subscription: plan, invoices and payments. We do not see or keep card numbers; Paystack does.',
          ],
        ],
      },
      {
        heading: 'Why we use it',
        text: [
          [
            'To give you the service you signed up for, and to keep it safe.',
            'To help you when you ask, and to tell you about your account, your shifts and your bills.',
            'To keep the financial records that the law asks for.',
            'To call or message you about offers, only if you ticked the box. You can change that answer at any time in Settings.',
          ],
          `The legal ground for each of these: [for the lawyer, with the section of ${LAW}].`,
        ],
      },
      {
        heading: 'Who can see it',
        text: [
          'People of a business see only the records of that business, each as far as their role allows. We do not sell personal data. We use these companies, each only for its own task:',
          [
            'Paystack, for payments of subscriptions.',
            'ZeptoMail, to send emails.',
            'Google (Firebase) and Expo, and the maker of your browser, to deliver notifications.',
            'Backblaze, for encrypted backups.',
            'PostHog, to measure how long it takes to get started. It gets times only, and no name, email address or business.',
            '[company and country of the server].',
          ],
          'Our own staff open the pages of a business only to help it, for a limited time, and the business sees that they did.',
          `Some of these companies are outside Nigeria. The safeguards for that: [for the lawyer, with the section of ${LAW}].`,
        ],
      },
      {
        heading: 'How long we keep it',
        text: [
          [
            'A sign-up that is not finished: one day.',
            'Reports of errors: 30 days.',
            'Backups: about 28 days.',
            'Records of a business: as long as the account is open, and up to 12 months after it is closed, unless a law asks for longer [for the lawyer].',
          ],
          'Financial records are never changed afterwards. A mistake is corrected by a new record beside it.',
        ],
      },
      {
        heading: 'What you can ask',
        text: [
          [
            'To see the data we keep about you, and to get a copy.',
            'To correct what is wrong.',
            'To delete it, or to stop using it, where no law asks us to keep it.',
            'To take back a yes you gave.',
          ],
          `Write to ${CONTACT}. We answer within 30 days. If you work for a business that uses Dip Ledger, ask the business; we help it to answer.`,
          `You can also complain to the Nigeria Data Protection Commission [for the lawyer: how, and the section of ${LAW}].`,
        ],
      },
      {
        heading: 'How we protect it',
        text: [
          'Traffic is encrypted. The records of each business are kept apart in the database. Every change is written in a log. If something goes wrong with your data, we tell you and the Nigeria Data Protection Commission as the law asks [for the lawyer: the time limits].',
        ],
      },
      {
        heading: 'On your phone or computer',
        text: [
          'The web pages use only the cookies that keep you signed in. There are no cookies for advertising or for following you. The station app keeps the records of its station on the phone, so that it works without internet.',
        ],
      },
    ],
  },
  terms: {
    intro: 'These terms are between your business and us. You accept them for your business.',
    sections: [
      {
        heading: 'Who the terms are between',
        text: [
          `"We" are ${WHO}, ${ADDRESS}. "You" are the business that signs up. Whoever signs up says that they may do so for the business.`,
        ],
      },
      {
        heading: 'What you get',
        text: [
          'Dip Ledger keeps the records of petrol stations: shifts, tanks, sales, stock, money and reports. Which parts you can use depends on your plan, as the billing page shows.',
          'Dip Ledger helps you to keep records. You stay responsible for what is in them, for your taxes and for what you tell the authorities.',
        ],
      },
      {
        heading: 'Trial, price and payment',
        text: [
          [
            'You start with a free trial. No card is needed.',
            'After it you pay for each station, for a month or a year ahead. The billing page shows the price before you pay.',
            'If you do not pay, you get reminders. After that the account becomes read-only: you can still read and export your records, but not add to them.',
            'We tell you ahead when a price or a plan of yours changes, as the billing page explains.',
          ],
          'Refunds: [for the lawyer].',
        ],
      },
      {
        heading: 'Payments of your customers',
        text: [
          'The money of your customers never passes through an account of ours. Where you connect your own Paystack account, it goes straight to you.',
        ],
      },
      {
        heading: 'What we ask of you',
        text: [
          [
            'Give each person their own account or PIN, and take it away when they leave.',
            'Enter only records that are true, and only data you may use.',
            'Do not try to reach the records of another business, or to overload the service.',
          ],
        ],
      },
      {
        heading: 'Your records are yours',
        text: [
          'We use them only to give you the service. An owner can export them, also when the account is read-only. Personal data in them is covered by the data processing terms.',
        ],
      },
      {
        heading: 'Ending',
        text: [
          'You can stop at any time; what you have paid for stays usable until its last day. We can close an account that breaks these terms, after telling you why [for the lawyer: how long before].',
        ],
      },
      {
        heading: 'If something goes wrong',
        text: [
          'We work to keep Dip Ledger running and your records safe, but no service is always there. The station app goes on working without internet.',
          'What we are liable for, and up to which amount: [for the lawyer].',
        ],
      },
      {
        heading: 'Changes and law',
        text: [
          'When these terms change we tell you before the new ones count. The law of the Federal Republic of Nigeria applies. Disputes: [for the lawyer].',
        ],
      },
    ],
  },
  processing: {
    intro:
      'Your business keeps personal data in Dip Ledger, of its staff for example. These terms say how we handle it for you.',
    sections: [
      {
        heading: 'Who does what',
        text: [
          `You decide which personal data goes in and why. ${WHO} handles it for you, and only to give you the service, as you tell us through Dip Ledger and in writing. The names the law gives to both: [for the lawyer, with the section of ${LAW}].`,
        ],
      },
      {
        heading: 'Which data, and of whom',
        text: [
          [
            'Your staff: names, staff numbers, roles, contact numbers of managers, and the records they make.',
            'People in your records: drivers, witnesses, suppliers, and names on your bank statements.',
          ],
          'Do not enter data that Dip Ledger does not ask for, such as health or religion.',
        ],
      },
      {
        heading: 'What we promise',
        text: [
          [
            'We keep the data of each business apart from that of the others.',
            'Only people of ours who need it can reach it, they keep it secret, and what they open is written in a log that you can read.',
            'We encrypt the traffic and the backups, and keep backups at another company.',
            'We tell you without delay when personal data of yours was lost, or seen by somebody who may not see it [for the lawyer: the time limit].',
            'We help you to answer people who ask about their data, and to show that you follow the law.',
          ],
        ],
      },
      {
        heading: 'Other companies we use',
        text: [
          'The privacy notice lists them. Each is bound to protect the data as we are. We tell you before a new one starts, so that you can object [for the lawyer: how long before, and data that leaves Nigeria].',
        ],
      },
      {
        heading: 'At the end',
        text: [
          'An owner can export all records as one file. Up to 12 months after the account is closed we delete personal data, except what a law makes us or you keep [for the lawyer].',
        ],
      },
      {
        heading: 'Checks',
        text: [
          'You can ask us how we keep these promises, and we answer in writing [for the lawyer: visits and audits].',
        ],
      },
    ],
  },
};
