// RPT-07, RPT-12, RPT-14: the back office's calls for reports. createApi (api.ts) gives them its `json` and `call`.
import type {
  ReportDocument,
  ReportExportFile,
  ReportExportQueued,
  ReportExportStatus,
  ReportFormat,
  ReportListItem,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Call = (method: string, path: string) => Promise<Response>;

export interface ReportAsked {
  /** Empty for every station the person may open. */
  stationId: string;
  from: string;
  to: string;
}

export function reportQuery(asked: ReportAsked, format?: ReportFormat): string {
  const query = new URLSearchParams();
  if (asked.stationId) query.set('stationId', asked.stationId);
  query.set('from', asked.from);
  query.set('to', asked.to);
  if (format) query.set('format', format);
  return query.toString();
}

/** The file name the API gave, from `attachment; filename="…"`. */
export function filenameOf(disposition: string | null, fallback: string): string {
  return /filename="([^"]+)"/.exec(disposition ?? '')?.[1] ?? fallback;
}

export function reportsApi(json: Json, call: Call) {
  return {
    /** RPT-14: the reports the person may open, with their groups. */
    list: () => json<ReportListItem[]>('GET', '/reports'),
    report: (key: string, asked: ReportAsked) =>
      json<ReportDocument>('GET', `/reports/${encodeURIComponent(key)}?${reportQuery(asked)}`),
    /** RPT-12: the report as a file. */
    export: async (key: string, asked: ReportAsked, format: ReportFormat) => {
      const response = await call(
        'GET',
        `/reports/${encodeURIComponent(key)}/export?${reportQuery(asked, format)}`,
      );
      return {
        name: filenameOf(response.headers.get('content-disposition'), `${key}.${format}`),
        file: await response.blob(),
      };
    },
    /** RPT-12: has a report of more than 10,000 rows made in the background. */
    requestExport: (key: string, asked: ReportAsked, format: ReportFormat) =>
      json<ReportExportQueued>('POST', `/reports/${encodeURIComponent(key)}/exports`, {
        ...(asked.stationId ? { stationId: asked.stationId } : {}),
        from: asked.from,
        to: asked.to,
        format,
      }),
    exported: (id: string) =>
      json<ReportExportStatus>('GET', `/reports/exports/${encodeURIComponent(id)}`),
    /** An address of the file that works for a few minutes. */
    exportedFile: (id: string) =>
      json<ReportExportFile>('GET', `/reports/exports/${encodeURIComponent(id)}/file`),
  };
}
