// The console's client for apps/api (ADR 0031). The browser sends the console's own session cookie; every check is
// the API's, and what this hides or shows is only for convenience.
import type {
  AddonTermsInput,
  AddonVersionInput,
  AiCapInput,
  AddOverrideInput,
  CompanySettings,
  ContactExportInput,
  ContactFilters,
  CreateCouponInput,
  EmailSettingsInput,
  LicenceDecisionInput,
  PaystackSettingsInput,
  PlanTermsInput,
  PlanVersionInput,
  PlatformContactList,
  PlatformLicence,
  PlatformLogEntry,
  PlatformMe,
  PlatformAddons,
  PlatformAnnouncements,
  PlatformPrivacyRequests,
  PrivacyAnswerInput,
  PrivacyRequestInput,
  PlatformMetrics,
  AnnouncementInput,
  PlatformPlans,
  PlatformSettings,
  PlatformTenantDetail,
  PlatformTenantList,
  ProviderBackInput,
  ProviderSettings,
  RolloutPreview,
  TenantListFilters,
  UpdatePlanInput,
} from '@dip-ledger/contracts';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function createApi(baseUrl: string, fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/platform${path}`, {
        method,
        credentials: 'include',
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, 'No connection to the server. Check your internet and try again.');
    }
    if (response.ok) return response;
    const text = await response.text();
    const answer = (text ? JSON.parse(text) : undefined) as unknown;
    const { message, code, issues } = (answer ?? {}) as {
      message?: string | string[];
      code?: string;
      issues?: { message: string }[];
    };
    // A refused form: say which values are wrong.
    const told = issues?.map((issue) => issue.message) ?? [
      message ?? 'Something went wrong. Try again.',
    ];
    throw new ApiError(response.status, [...new Set(told.flat())].join('. '), code);
  }
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const text = await (await send(method, path, body)).text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
  const get = <T>(path: string) => call<T>('GET', path);
  const post = <T = void>(path: string, body: unknown = {}) => call<T>('POST', path, body);

  return {
    me: () => get<PlatformMe>('/me'),
    signIn: (email: string, password: string) =>
      post<{ next: 'code' | 'set_up' }>('/auth/sign-in/email', { email, password }),
    setUpCodes: (password: string) =>
      post<{ totpURI: string; backupCodes: string[] }>('/auth/two-factor/enable', { password }),
    enterCode: (code: string) => post('/auth/two-factor/verify-totp', { code }),
    enterRecoveryCode: (code: string) => post('/auth/two-factor/verify-backup-code', { code }),
    newRecoveryCodes: (password: string) =>
      post<{ backupCodes: string[] }>('/auth/two-factor/generate-backup-codes', { password }),
    changePassword: (currentPassword: string, newPassword: string) =>
      post('/auth/change-password', { currentPassword, newPassword }),
    signOut: () => post('/auth/sign-out'),

    tenants: (filters: TenantListFilters) =>
      get<PlatformTenantList>(`/tenants?${new URLSearchParams(given(filters)).toString()}`),
    tenant: (id: string) => get<PlatformTenantDetail>(`/tenants/${id}`),
    extendTrial: (id: string, body: { lastDay: string; reason: string }) =>
      post(`/tenants/${id}/trial`, body),
    applyCoupon: (id: string, body: { code: string; reason: string }) =>
      post(`/tenants/${id}/coupon`, body),
    transferReceived: (
      id: string,
      billId: string,
      body: { amountKobo: string; bankReference: string },
    ) => post(`/tenants/${id}/transfers/${billId}`, body),
    setSuspended: (id: string, body: { suspended: boolean; reason: string }) =>
      post(`/tenants/${id}/suspension`, body),
    openBackOffice: (id: string) => post<{ url: string }>(`/tenants/${id}/support`),
    addOverride: (id: string, body: AddOverrideInput) => post(`/tenants/${id}/overrides`, body),
    endOverride: (id: string, overrideId: string, reason: string) =>
      post(`/tenants/${id}/overrides/${overrideId}/end`, { reason }),

    contacts: (filters: ContactFilters & { page?: string }) =>
      get<PlatformContactList>(`/contacts?${new URLSearchParams(given(filters)).toString()}`),
    exportContacts: async (
      body: Omit<ContactExportInput, 'role' | 'pays' | 'offers'> & ContactFilters,
    ) => (await send('POST', '/contacts/export', body)).blob(),

    licences: () => get<PlatformLicence[]>('/licences'),
    licenceFile: (id: string) => get<{ url: string }>(`/licences/${id}/file`),
    decideLicence: (id: string, body: LicenceDecisionInput) =>
      post(`/licences/${id}/decision`, body),

    plans: () => get<PlatformPlans>('/plans'),
    addPlan: (body: { name: string; terms: PlanTermsInput }) => post('/plans', body),
    updatePlan: (id: string, body: UpdatePlanInput) => call<void>('PATCH', `/plans/${id}`, body),
    orderPlans: (ids: string[]) => call<void>('PUT', '/plans/order', { ids }),
    previewVersion: (id: string, body: Omit<PlanVersionInput, 'reason'>) =>
      post<RolloutPreview>(`/plans/${id}/versions/preview`, body),
    publishVersion: (id: string, body: PlanVersionInput) => post(`/plans/${id}/versions`, body),
    previewMove: (body: { fromVersionId: string; toVersionId: string }) =>
      post<RolloutPreview>('/plan-moves/preview', body),
    movePlan: (body: { fromVersionId: string; toVersionId: string; reason: string }) =>
      post('/plan-moves', body),
    addons: () => get<PlatformAddons>('/addons'),
    addAddon: (body: { name: string; terms: AddonTermsInput }) => post('/addons', body),
    updateAddon: (id: string, body: UpdatePlanInput) => call<void>('PATCH', `/addons/${id}`, body),
    orderAddons: (ids: string[]) => call<void>('PUT', '/addons/order', { ids }),
    previewAddon: (id: string, body: Omit<AddonVersionInput, 'reason'>) =>
      post<RolloutPreview>(`/addons/${id}/versions/preview`, body),
    publishAddon: (id: string, body: AddonVersionInput) => post(`/addons/${id}/versions`, body),
    previewAiCap: (body: Omit<AiCapInput, 'reason'>) =>
      post<RolloutPreview>('/ai-cap/preview', body),
    setAiCap: (body: AiCapInput) => post('/ai-cap', body),
    metrics: () => get<PlatformMetrics>('/metrics'),
    announcements: () => get<PlatformAnnouncements>('/announcements'),
    publishAnnouncement: (body: AnnouncementInput) => post('/announcements', body),
    stopAnnouncement: (id: string) => post(`/announcements/${id}/stop`),
    privacyRequests: () => get<PlatformPrivacyRequests>('/privacy-requests'),
    addPrivacyRequest: (body: PrivacyRequestInput) => post('/privacy-requests', body),
    answerPrivacyRequest: (id: string, body: PrivacyAnswerInput) =>
      post(`/privacy-requests/${id}/answer`, body),
    addCoupon: (body: CreateCouponInput) => post('/coupons', body),
    endCoupon: (id: string) => post(`/coupons/${id}/end`),

    settings: () => get<PlatformSettings>('/settings'),
    saveCompany: (body: CompanySettings) => call<void>('PUT', '/settings/company', body),
    setTrialDays: (days: number) => call<void>('PUT', '/settings/trial', { days }),
    setSignUpEmails: (perHour: number) =>
      call<void>('PUT', '/settings/sign-up-emails', { perHour }),
    providers: () => get<ProviderSettings>('/settings/providers'),
    savePaystack: (body: PaystackSettingsInput) =>
      call<void>('PUT', '/settings/providers/paystack', body),
    saveEmail: (body: EmailSettingsInput) => call<void>('PUT', '/settings/providers/email', body),
    goBack: (provider: 'paystack' | 'email', body: ProviderBackInput) =>
      post(`/settings/providers/${provider}/back`, body),
    checkPaystack: () => post('/settings/providers/paystack/check'),
    testEmail: () => post('/settings/providers/email/test'),
    addVatRate: (body: { rateBp: number; from: string; reason: string }) =>
      post('/settings/vat-rates', body),
    addMinAppVersion: (body: { version: string | null; from?: string; reason: string }) =>
      post('/settings/min-app-versions', body),
    log: () => get<PlatformLogEntry[]>('/log'),
  };
}

/** An empty filter is left out. */
export const given = (filters: Partial<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(filters).filter(([, value]) => value)) as Record<
    string,
    string
  >;

export const api = createApi(process.env.API_URL ?? '');
