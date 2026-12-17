import { createApi } from '../lib/api';

/** The browser's API client. API_URL is built in by next.config.ts. */
export const api = createApi(process.env.API_URL || 'http://localhost:4000');
