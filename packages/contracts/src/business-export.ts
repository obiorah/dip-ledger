/** NFR-08 (ADR 0029): an export of the whole business, as an owner sees it under Settings. */
export interface BusinessExport {
  id: string;
  /** Who asked for it. */
  requestedBy: string;
  requestedAt: string;
  status: 'pending' | 'ready' | 'failed' | 'expired';
  /** When the file is deleted; null until it is ready. */
  expiresAt: string | null;
}

export interface BusinessExportAsked {
  id: string;
  /** false: nobody is emailed, so the page is where to look. */
  emailed: boolean;
}

/** An address that gives the file for a few minutes. */
export interface BusinessExportFile {
  url: string;
}
