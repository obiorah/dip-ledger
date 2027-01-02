// The back office's client for apps/api. The browser calls the API directly with the session cookie
// (CORS with credentials; in staging and production the cookie is shared across *.dipledger.com).
// Every check here is for the user's convenience only: the API checks permissions on every call.
import type {
  BusinessExport,
  BusinessExportAsked,
  BusinessExportFile,
  ContactNumbersInput,
  CreateInvitationInput,
  DocumentInput,
  DocumentList,
  DocumentUpload,
  LicenceUpload,
  LicenceUploadInput,
  NotificationInbox,
  NotificationPreference,
  NotificationPreferenceInput,
  Overview,
  OverviewShiftDetail,
  OverviewTrend,
  SummaryTime,
  OwnNumbers,
  OwnNumbersInput,
  PushSettings,
  PushTokenInput,
  ShiftApproval,
  ShiftCorrectionInput,
  ShiftDay,
  ShiftSales,
  SignUpDone,
  StationLicence,
  SupportGrantInput,
  SupportOverview,
  SignUpInput,
  SignUpStarted,
  TerminalTotalInput,
  StockRecordLayoutSettings,
  UpdateSettingsInput,
  VarianceDecisionInput,
  OpenSample,
  SampleState,
  PinApprovalItem,
} from '@dip-ledger/contracts';
import type {
  Permission,
  RoleAssignment,
  RoleKey,
  RowProblem,
  SetupProgress,
  SetupStepKey,
} from '@dip-ledger/domain';
import {
  historyQuery,
  type CatalogueOptions,
  type CataloguePage,
  type CompanyDetails,
  type CurrentPrices,
  type FuelProduct,
  type ImportCheck,
  type Item,
  type ItemInput,
  type MeterReset,
  type NozzleInput,
  type PriceHistory,
  type PriceHistoryFilters,
  type SetPrice,
  type StationDetails,
  type StationInput,
  type StationSetup,
  type TankInput,
} from './setup';
import { martApi } from './mart-api';
import { stockApi } from './stock-api';
import { bankingApi } from './banking-api';
import { expensesApi } from './expenses-api';
import { reportsApi } from './reports-api';
import { billingApi } from './billing-api';
import { wetStockApi } from './wet-stock-api';

export type Fetch = typeof fetch;

export interface Business {
  id: string;
  name: string;
  logo: string | null;
  /** ONB-05: made of sample data, for this business of the same owner. */
  sampleOf?: string | null;
}

export interface Me {
  user: { id: string; name: string; email: string | null } | null;
  activeTenantId: string | null;
  membershipId: string | null;
  businesses: Business[];
  roles: RoleAssignment[];
  permissions: Partial<Record<Permission, 'all' | string[]>>;
  /** ADM-06: a platform admin looking in with the owner's consent. */
  support?: { until: string; mayWrite: boolean };
}

export interface Station {
  id: string;
  name: string;
}

export interface StaffMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string | null;
  staffNumber: string | null;
  deactivatedAt: string | null;
  roles: { id: string; role: RoleKey; stationId: string | null }[];
  /** ONB-03: a manager's numbers, only when an owner looks. */
  numbers?: ContactNumbersInput;
}

export interface Invitation {
  id: string;
  email: string | null;
  name: string;
  roles: RoleAssignment[];
  by: 'email' | 'code';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
}

export interface CreatedInvitation {
  id: string;
  expiresAt: string;
  code?: string;
}

export interface AuditEntry {
  seq: string;
  serverAt: string;
  deviceAt: string | null;
  userId: string | null;
  deviceId: string | null;
  stationId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
}

export interface AuditFilters {
  from?: string;
  to?: string;
  userId?: string;
  stationId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
}

/** PLT-13: where a page of the audit log starts, from the newer or older cursor of the page shown. */
export interface AuditPageAt {
  before?: string;
  after?: string;
}

/** PLT-13: one page of 50, newest first, the total that match, and the cursors of the next pages. */
export interface AuditPage {
  entries: AuditEntry[];
  total: number;
  newer: string | null;
  older: string | null;
}

export interface Device {
  id: string;
  name: string;
  stationId: string;
  stationName: string;
  createdAt: string;
  revokedAt: string | null;
  /** DEV-S3: when the device last synced; null if it never has. */
  lastSyncedAt: string | null;
  /** DEV-04: server time minus device time at its last sync, in ms; null until known. */
  clockOffsetMs: number | null;
  /** DEV-10: what the device reported at its last contact; null until it reports. */
  pendingUploads: number | null;
  appVersion: string | null;
  batteryPercent: number | null;
}

/** DEV-09: an upload the server held or refused, or flagged, for the station's managers. */
export interface AttentionItem {
  id: string;
  deviceId: string;
  deviceName: string;
  stationId: string;
  stationName: string;
  table: string;
  recordId: string;
  /** Applied ones are listed only to show a note: SHF-03 "price corrected" (ADR 0007 item 4). */
  status: 'held' | 'rejected' | 'applied';
  code: string | null;
  reason: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  receivedAt: string;
  fromRevokedDevice: boolean;
  /** What the record says. */
  data: Record<string, unknown>;
  /** DEV-09 (CTO, 28 Dec 2026): who marked it dealt with, when, and their note; null while open. */
  dealtWith?: { byName: string | null; at: string; note: string | null } | null;
}

export interface RegistrationCode {
  id: string;
  code: string;
  qrPayload: string;
  stationId: string;
  name: string;
  expiresAt: string;
}

/** The API refused or failed. `code` is the API's machine-readable reason when it gave one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    /** SET-03, SET-08: what is wrong, by row and column. */
    readonly problems: RowProblem[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function errorFrom(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const record = (body ?? {}) as {
    code?: unknown;
    message?: unknown;
    issues?: { message: string }[];
    problems?: RowProblem[];
  };
  const code = typeof record.code === 'string' ? record.code : undefined;
  const raw = Array.isArray(record.message) ? record.message.join('; ') : record.message;
  // A refused form: say which values are wrong rather than "Invalid request".
  const issues = Array.isArray(record.issues)
    ? [...new Set(record.issues.map((issue) => issue.message))].join('; ')
    : '';
  // The name of a permission says nothing to the person who lacks it.
  const technical = code === 'PERMISSION_DENIED' && String(raw).startsWith('Missing permission');
  const message =
    issues ||
    (typeof raw === 'string' && raw && !technical ? raw : defaultMessage(response.status));
  return new ApiError(
    response.status,
    message,
    code,
    Array.isArray(record.problems) ? record.problems : [],
  );
}

function defaultMessage(status: number): string {
  if (status === 401) return 'You are signed out. Sign in again.';
  if (status === 403) return 'You do not have permission to do that.';
  if (status === 404) return 'Not found. It may have been removed.';
  if (status >= 500) return 'Something went wrong on our side. Try again.';
  return 'The request was refused.';
}

/** Builds the audit query string: only the filters that are set, in a stable order. */
export function auditQuery(
  filters: AuditFilters,
  format: 'json' | 'csv' = 'json',
  at: AuditPageAt = {},
): string {
  const params = new URLSearchParams();
  for (const key of [
    'from',
    'to',
    'userId',
    'stationId',
    'action',
    'entityType',
    'entityId',
  ] as const) {
    const value = filters[key]?.trim();
    if (value) params.set(key, value);
  }
  if (format === 'csv') params.set('format', 'csv');
  // The CSV holds every entry that matches; only the screen is read a page at a time.
  else if (at.before) params.set('before', at.before);
  else if (at.after) params.set('after', at.after);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function createApi(baseUrl: string, fetchImpl: Fetch = fetch) {
  const root = baseUrl.replace(/\/+$/, '');

  async function call(method: string, path: string, body?: unknown): Promise<Response> {
    // SET-08: a file goes as it is; everything else is JSON.
    const file = body instanceof Blob;
    const response = await fetchImpl(`${root}${path}`, {
      method,
      credentials: 'include',
      headers:
        body === undefined
          ? {}
          : { 'content-type': file ? 'application/octet-stream' : 'application/json' },
      body: body === undefined || file ? body : JSON.stringify(body),
    });
    if (!response.ok) throw await errorFrom(response);
    return response;
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await call(method, path, body);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    // ONB-01, ONB-02.
    signUpTerms: () => json<{ trialDays: number }>('GET', '/sign-up'),
    signUp: (input: SignUpInput) => json<SignUpStarted>('POST', '/sign-up', input),
    resendSignUpCode: (signUpId: string) =>
      json<SignUpStarted>('POST', '/sign-up/resend', { signUpId }),
    verifySignUp: (signUpId: string, code: string) =>
      json<SignUpDone>('POST', '/sign-up/verify', { signUpId, code }),

    // PLT-03: password or a 6-digit email code.
    signInWithPassword: (email: string, password: string) =>
      json<unknown>('POST', '/auth/sign-in/email', { email, password }),
    sendEmailCode: (email: string) =>
      json<unknown>('POST', '/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }),
    signInWithCode: (email: string, otp: string) =>
      json<unknown>('POST', '/auth/sign-in/email-otp', { email, otp }),
    signOut: () => json<unknown>('POST', '/auth/sign-out', {}),

    // PLT-08: who am I, and which business is active.
    me: () => json<Me>('GET', '/me'),
    setActiveBusiness: (tenantId: string) =>
      json<unknown>('POST', '/auth/organization/set-active', { organizationId: tenantId }),

    stations: () => json<Station[]>('GET', '/stations'),

    // PLT-04 to PLT-10, ROLE-01 to ROLE-04.
    staff: () => json<StaffMember[]>('GET', '/staff'),
    invitations: () => json<Invitation[]>('GET', '/staff/invitations'),
    ownNumbers: () => json<OwnNumbers>('GET', '/me/contact'),
    saveOwnNumbers: (input: OwnNumbersInput) => json<OwnNumbers>('PUT', '/me/contact', input),
    putNumbersAway: () => json<void>('POST', '/me/contact/put-away'),
    saveManagerNumbers: (membershipId: string, input: ContactNumbersInput) =>
      json<void>('PUT', `/staff/${membershipId}/contact`, input),
    invite: (input: CreateInvitationInput) =>
      json<CreatedInvitation>('POST', '/staff/invitations', input),
    revokeInvitation: (id: string) => json<void>('POST', `/staff/invitations/${id}/revoke`),
    deactivate: (membershipId: string, reason: string) =>
      json<void>('POST', `/staff/${membershipId}/deactivate`, { reason }),
    // PLT-10: reactivated, not re-invited.
    reactivate: (membershipId: string, reason: string) =>
      json<void>('POST', `/staff/${membershipId}/reactivate`, { reason }),
    assignRole: (membershipId: string, role: RoleAssignment) =>
      json<{ id: string }>('POST', `/staff/${membershipId}/roles`, role),
    revokeRole: (membershipId: string, assignmentId: string) =>
      json<void>('POST', `/staff/${membershipId}/roles/${assignmentId}/revoke`),
    resetPin: (membershipId: string, temporaryPin: string) =>
      json<void>('POST', `/staff/${membershipId}/pin/reset`, { temporaryPin }),
    unlockPin: (membershipId: string, deviceId: string) =>
      json<void>('POST', `/staff/${membershipId}/pin/unlock`, { deviceId }),
    acceptInvitation: (input: { tenantId: string; token: string; password?: string }) =>
      json<unknown>('POST', '/invitations/accept', input),

    // PLT-13.
    audit: (filters: AuditFilters, at: AuditPageAt = {}) =>
      json<AuditPage>('GET', `/audit-log${auditQuery(filters, 'json', at)}`),
    auditCsv: async (filters: AuditFilters) =>
      (await call('GET', `/audit-log${auditQuery(filters, 'csv')}`)).text(),

    // DEV-01, DEV-S4.
    devices: () => json<Device[]>('GET', '/devices'),
    createRegistrationCode: (stationId: string, name: string) =>
      json<RegistrationCode>('POST', '/devices/registration-codes', { stationId, name }),
    revokeDevice: (id: string) => json<void>('POST', `/devices/${id}/revoke`),

    // DEV-09.
    syncAttention: (view: 'open' | 'dealt' = 'open') =>
      json<AttentionItem[]>('GET', `/sync/attention${view === 'dealt' ? '?view=dealt' : ''}`),
    syncAttentionSummary: () => json<{ open: number }>('GET', '/sync/attention/summary'),
    markDealt: (ids: string[], note: string) =>
      json<{ dealt: number }>('POST', '/sync/attention/dealt', note ? { ids, note } : { ids }),
    approveHeld: (id: string, reason: string) =>
      json<void>('POST', `/sync/attention/${id}/approve`, reason ? { reason } : {}),
    refuseHeld: (id: string, reason: string) =>
      json<void>('POST', `/sync/attention/${id}/refuse`, { reason }),

    // SHF-06, POS-09: what the caller approved with their PIN on a phone.
    pinApprovals: () => json<PinApprovalItem[]>('GET', '/sync/pin-approvals'),
    notMyApproval: (id: string, note: string) =>
      json<void>('POST', `/sync/pin-approvals/${id}/not-me`, note ? { note } : {}),

    // SHF-11, SHF-12, BR-SHF-08.
    shiftApprovals: () => json<ShiftApproval[]>('GET', '/shifts/approvals'),
    decideVariance: (declarationId: string, input: VarianceDecisionInput) =>
      json<void>('POST', `/shifts/approvals/${declarationId}/decision`, input),
    // RPT-01, RPT-14: the day across the caller's stations, and one shift for the panel.
    overview: (tradingDay?: string) =>
      json<Overview>('GET', `/overview${tradingDay ? `?tradingDay=${tradingDay}` : ''}`),
    overviewTrend: (tradingDay?: string, stationId?: string) => {
      const query = new URLSearchParams({
        ...(tradingDay ? { tradingDay } : {}),
        ...(stationId ? { stationId } : {}),
      }).toString();
      return json<OverviewTrend>('GET', `/overview/trend${query ? `?${query}` : ''}`);
    },
    overviewShift: (shiftId: string) =>
      json<OverviewShiftDetail>('GET', `/overview/shifts/${shiftId}`),
    // SHF-13, SHF-15.
    shiftReports: (stationId: string, tradingDay: string) =>
      json<ShiftDay>(
        'GET',
        `/shifts/reports?${new URLSearchParams({ stationId, tradingDay }).toString()}`,
      ),
    // SHF-15: a page of a shift's sales, oldest first.
    shiftSales: (shiftId: string, offset = 0) =>
      json<ShiftSales>('GET', `/shifts/${shiftId}/sales?offset=${offset}`),
    enterTerminalTotal: (input: TerminalTotalInput) =>
      json<{ id: string } | undefined>('POST', '/shifts/terminal-totals', input),
    /**
     * NFR-22, SHF-13: keeps a photo of a record. It asks for a link, sends the file to storage, then says it
     * is stored. Sending the same photo again is harmless.
     */
    storeDocument: async (input: DocumentInput, photo: Blob): Promise<void> => {
      const answer = await json<DocumentUpload>('POST', '/documents/uploads', input);
      if (answer.status === 'upload') {
        const sent = await fetchImpl(answer.uploadUrl, {
          method: 'PUT',
          headers: answer.headers,
          body: photo,
        });
        if (!sent.ok) throw new ApiError(sent.status, 'The photo could not be uploaded.');
      }
      await json<void>('POST', '/documents/stored', input);
    },
    // ADM-06.
    supportAccess: () => json<SupportOverview>('GET', '/support/grants'),
    openSupport: (input: SupportGrantInput) => json<void>('POST', '/support/grants', input),
    endSupport: (id: string) => json<void>('POST', `/support/grants/${id}/end`, {}),
    supportPage: (page: string) => json<void>('POST', '/support/page-views', { page }),
    leaveSupport: () => json<void>('POST', '/support/leave', {}),
    // NFR-08.
    businessExports: () => json<BusinessExport[]>('GET', '/business-exports'),
    askBusinessExport: () => json<BusinessExportAsked>('POST', '/business-exports', {}),
    businessExportFile: (id: string) =>
      json<BusinessExportFile>('POST', `/business-exports/${id}/file`, {}),
    // ONB-06.
    stationLicence: (stationId: string) =>
      json<StationLicence>('GET', `/stations/${stationId}/licence`),
    sendLicence: async (
      stationId: string,
      file: Blob,
      contentType: LicenceUploadInput['contentType'],
    ): Promise<void> => {
      const input = { contentType, sizeBytes: file.size };
      const path = `/stations/${stationId}/licence`;
      const { id, uploadUrl, headers } = await json<LicenceUpload>('POST', `${path}/upload`, input);
      const sent = await fetchImpl(uploadUrl, { method: 'PUT', headers, body: file });
      if (!sent.ok) throw new ApiError(sent.status, 'The file could not be sent. Try again.');
      await json<StationLicence>('POST', path, { ...input, id });
    },
    /** NFR-22: the photos of a record, each with a short-lived link. */
    documents: (docType: DocumentInput['docType'], entityId: string) =>
      json<DocumentList>(
        'GET',
        `/documents?${new URLSearchParams({ docType, entityId }).toString()}`,
      ),
    reopenShift: (shiftId: string, reason: string) =>
      json<void>('POST', `/shifts/${shiftId}/reopen`, { reason }),
    correctShift: (shiftId: string, input: ShiftCorrectionInput) =>
      json<void>('POST', `/shifts/${shiftId}/corrections`, input),
    settings: () =>
      json<
        Required<
          Pick<UpdateSettingsInput, 'varianceTier1Kobo' | 'varianceTier2Kobo' | 'tradingDayStart'>
        > &
          Pick<CompanyDetails, 'logoUrl' | 'tradingDays'>
      >('GET', '/settings'),
    setupProgress: () => json<SetupProgress>('GET', '/setup/progress'),
    dismissSetupStep: (step: SetupStepKey, dismissed: boolean) =>
      json<SetupProgress>('POST', '/setup/dismiss', { step, dismissed }),
    // ONB-05: the owner's sample data. Both answers name the business to open next.
    sample: () => json<SampleState>('GET', '/sample'),
    loadSample: () => json<OpenSample>('POST', '/sample'),
    removeSample: () => json<{ tenantId: string }>('POST', '/sample/removal'),
    companyDetails: () => json<CompanyDetails>('GET', '/settings'),
    /** PLT-14: uploads the image to storage, then makes it the logo. */
    uploadLogo: async (image: File): Promise<void> => {
      const { key, uploadUrl } = await json<{ key: string; uploadUrl: string }>(
        'POST',
        '/settings/logo-upload',
        { contentType: image.type },
      );
      const stored = await fetchImpl(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': image.type },
        body: image,
      });
      if (!stored.ok) throw new ApiError(stored.status, 'The logo could not be uploaded.');
      await json<void>('POST', '/settings/logo', { key });
    },
    stockRecordLayout: () => json<StockRecordLayoutSettings>('GET', '/stock-record-layout'),
    setStockRecordLayout: (input: StockRecordLayoutSettings) =>
      json<StockRecordLayoutSettings>('PUT', '/stock-record-layout', input),
    // NOT-04: when the daily owner summary goes out.
    summaryTime: () => json<SummaryTime>('GET', '/settings/daily-summary'),
    setSummaryTime: (time: string) => json<SummaryTime>('PUT', '/settings/daily-summary', { time }),
    updateSettings: (input: UpdateSettingsInput) => json<unknown>('PATCH', '/settings', input),

    // SET-01, SET-03 to SET-06, SET-14.
    stationDetails: () =>
      json<{ stations: StationDetails[]; mayEdit: boolean }>('GET', '/stations/details'),
    stationSetup: (id: string) => json<StationSetup>('GET', `/stations/${id}`),
    createStation: (input: StationInput) => json<{ id: string }>('POST', '/stations', input),
    updateStation: (id: string, input: Partial<StationInput> & { archived?: boolean }) =>
      json<void>('PATCH', `/stations/${id}`, input),
    createTank: (stationId: string, input: TankInput & { productId: string }) =>
      json<{ id: string }>('POST', `/stations/${stationId}/tanks`, input),
    updateTank: (id: string, input: Partial<TankInput> & { archived?: boolean }) =>
      json<void>('PATCH', `/tanks/${id}`, input),
    setCalibration: (tankId: string, rows: { dipMm: number; volumeMilli: string }[]) =>
      json<void>('PUT', `/tanks/${tankId}/calibration`, { rows }),
    createPump: (stationId: string, input: { name: string; nozzles: NozzleInput[] }) =>
      json<{ id: string }>('POST', `/stations/${stationId}/pumps`, input),
    updatePump: (id: string, input: { name?: string; archived?: boolean }) =>
      json<void>('PATCH', `/pumps/${id}`, input),
    setPumpService: (id: string, outOfService: boolean, reason: string) =>
      json<void>('POST', `/pumps/${id}/service`, { outOfService, reason }),
    addNozzle: (pumpId: string, input: NozzleInput) =>
      json<{ id: string }>('POST', `/pumps/${pumpId}/nozzles`, input),
    updateNozzle: (id: string, input: { name?: string; tankId?: string; archived?: boolean }) =>
      json<void>('PATCH', `/nozzles/${id}`, input),
    meterResets: (nozzleId: string) =>
      json<MeterReset[]>('GET', `/nozzles/${nozzleId}/meter-resets`),
    resetMeter: (
      nozzleId: string,
      input: { oldFinal: string; newStart: string; reason: string; photoKey: string | null },
    ) => json<{ id: string }>('POST', `/nozzles/${nozzleId}/meter-resets`, input),
    /** SET-05: the photo goes straight to storage; its key goes with the reset. */
    uploadMeterPhoto: async (photo: File): Promise<string> => {
      const { key, uploadUrl } = await json<{ key: string; uploadUrl: string }>(
        'POST',
        '/meter-resets/photo-upload',
        { contentType: photo.type },
      );
      const stored = await fetchImpl(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': photo.type },
        body: photo,
      });
      if (!stored.ok) throw new ApiError(stored.status, 'The photo could not be uploaded.');
      return key;
    },

    // SET-02, SET-07 to SET-09.
    fuelProducts: () => json<{ products: FuelProduct[]; mayEdit: boolean }>('GET', '/products'),
    createFuelProduct: (input: { name: string; unit: string }) =>
      json<{ id: string }>('POST', '/products', input),
    updateFuelProduct: (id: string, input: { name?: string; archived?: boolean }) =>
      json<void>('PATCH', `/products/${id}`, input),
    catalogue: (query: { q: string; categoryId: string; archived: boolean; offset: number }) => {
      const params = new URLSearchParams({
        archived: String(query.archived),
        offset: String(query.offset),
      });
      if (query.q.trim()) params.set('q', query.q.trim());
      if (query.categoryId) params.set('categoryId', query.categoryId);
      return json<CataloguePage>('GET', `/catalogue?${params.toString()}`);
    },
    catalogueOptions: () => json<CatalogueOptions>('GET', '/catalogue/options'),
    catalogueItem: (id: string) => json<Item>('GET', `/catalogue/${id}`),
    createItem: (input: ItemInput) => json<{ id: string }>('POST', '/catalogue', input),
    updateItem: (id: string, input: Partial<Omit<ItemInput, 'unit'>> & { archived?: boolean }) =>
      json<void>('PATCH', `/catalogue/${id}`, input),
    createCategory: (name: string) => json<unknown>('POST', '/catalogue/categories', { name }),
    updateCategory: (id: string, input: { name?: string; archived?: boolean }) =>
      json<void>('PATCH', `/catalogue/categories/${id}`, input),
    loadStarterCategories: (keys: string[]) =>
      json<unknown>('POST', '/catalogue/categories/starter', { keys }),
    createCustomField: (name: string) =>
      json<unknown>('POST', '/catalogue/custom-fields', { name }),
    updateCustomField: (id: string, input: { name?: string; archived?: boolean }) =>
      json<void>('PATCH', `/catalogue/custom-fields/${id}`, input),
    importTemplate: async () => (await call('GET', '/catalogue/import/template')).blob(),
    checkImport: (file: Blob) => json<ImportCheck>('POST', '/catalogue/import/check', file),
    importItems: (file: Blob) =>
      json<{ created: number; priced: number; unpriced: number }>(
        'POST',
        '/catalogue/import',
        file,
      ),

    // SET-10 to SET-13.
    prices: (productId?: string) =>
      json<CurrentPrices>('GET', `/prices${productId ? `?productId=${productId}` : ''}`),
    setPrice: (input: SetPrice) => json<{ ids: string[] }>('POST', '/prices', input),
    cancelPrice: (id: string) => json<void>('POST', `/prices/${id}/cancel`),
    returnToCompanyPrice: (input: {
      productId: string;
      unitId: string | null;
      stationId: string;
      scheduledIds: string[];
    }) => json<{ priceKobo: string }>('POST', '/prices/return-to-company', input),
    priceHistory: (filters: PriceHistoryFilters) =>
      json<PriceHistory>('GET', `/prices/history${historyQuery(filters)}`),
    priceHistoryCsv: async (filters: PriceHistoryFilters) =>
      (await call('GET', `/prices/history${historyQuery(filters, 'csv')}`)).blob(),

    // NOT-01, NOT-02.
    liveUrl: `${root.replace(/^http/, 'ws')}/live`,
    notifications: () => json<NotificationInbox>('GET', '/notifications'),
    readNotifications: (ids: string[]) => json<void>('POST', '/notifications/read', { ids }),
    notificationPreferences: () =>
      json<NotificationPreference[]>('GET', '/notifications/preferences'),
    chooseNotification: (input: NotificationPreferenceInput) =>
      json<void>('PUT', '/notifications/preferences', input),

    // NOT-07.
    pushSettings: () => json<PushSettings>('GET', '/notifications/push'),
    pushOn: (input: PushTokenInput) => json<void>('POST', '/notifications/push', input),
    pushOff: (endpoint: string) => json<void>('POST', '/notifications/push/off', { endpoint }),

    // POS-02, POS-06, POS-11.
    mart: martApi(json),
    // INV-02, INV-11.
    stock: stockApi(json, call),
    // WET-03 to WET-12.
    wetStock: wetStockApi(json),
    // EXP1-01, EXP1-02, EXP1-05.
    bank: bankingApi(json),
    expenses: expensesApi(json),
    // RPT-07, RPT-12, RPT-14.
    reports: reportsApi(json, call),
    // BIL-02 to BIL-14.
    billing: billingApi(json, call),
  };
}

export type Api = ReturnType<typeof createApi>;
