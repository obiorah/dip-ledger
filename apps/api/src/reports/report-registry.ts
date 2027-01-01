import { Injectable } from '@nestjs/common';
import type { FeatureKey, ReportKind } from '@dip-ledger/domain';
import type { ReportDocument } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';

// RPT-14, NFR-15 (P1.7): the reports the Reports list offers. Each module registers its reports when it starts
// (as the sync handlers do), so a new report needs no change here: it brings its title, who may open it and
// how its rows are made; the frame (station, period, "as at", Excel and PDF) is ReportsService's.

/** The stations and days a report is made for, already checked against the person's roles. */
export interface ReportContext {
  auth: TenantAuth;
  /** The chosen station, or every station the person may open this report for, by name. */
  stations: { id: string; name: string }[];
  /** True when the person chose one station. */
  oneStation: boolean;
  from: string;
  to: string;
  /** The current trading day: figures for it are not final. */
  today: string;
  now: Date;
}

/** What a report makes; the frame adds the title, business, station, period and "as at". */
export type ReportBody = Pick<
  ReportDocument,
  'columns' | 'rows' | 'totals' | 'sections' | 'trends' | 'notes'
>;

export interface ReportDefinition {
  /** In the address: /reports/payment-mix. */
  key: string;
  title: string;
  /** One line under the title in the Reports list. */
  description: string;
  /** The heading it is listed under. */
  group: string;
  kind: ReportKind;
  /** The plan must include one of these (BIL-08). */
  features: readonly FeatureKey[];
  /** RPT-03: always one station and one day; anything else is refused. */
  oneDay?: boolean;
  build(context: ReportContext): Promise<ReportBody>;
}

/** The headings of the Reports list, in this order; a group not named here comes after them. */
export const REPORT_GROUPS = ['Sales and cash', 'Stock', 'Staff', 'Expenses'] as const;

@Injectable()
export class ReportRegistry {
  private readonly definitions = new Map<string, ReportDefinition>();

  register(definition: ReportDefinition): void {
    if (!/^[a-z][a-z0-9-]*$/.test(definition.key))
      throw new Error(`A report key is lowercase words joined by hyphens: ${definition.key}`);
    if (this.definitions.has(definition.key))
      throw new Error(`A report ${definition.key} is already registered`);
    this.definitions.set(definition.key, definition);
  }

  get(key: string): ReportDefinition | undefined {
    return this.definitions.get(key);
  }

  all(): ReportDefinition[] {
    return [...this.definitions.values()];
  }
}
