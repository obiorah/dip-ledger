import type { IncomingMessage, ServerResponse } from 'node:http';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * NFR-04: a browser sends our session cookie with a request from any page of our domain, whoever wrote that page. So a
 * request that changes something and comes with a cookie has to come from one of our own pages. What another page's
 * form cannot send needs no such check: a bearer token or a device's credential.
 */
export function onlyFromOwnPages(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
): void {
  const { cookie, authorization, origin } = request.headers;
  if (
    READS.has(request.method ?? 'GET') ||
    !cookie ||
    authorization ||
    request.headers['x-device-credential'] ||
    isOurs(origin)
  )
    return next();
  response.writeHead(403, { 'content-type': 'application/json' }).end(
    JSON.stringify({
      statusCode: 403,
      code: 'FOREIGN_ORIGIN',
      message: 'This request did not come from a Dip Ledger page',
    }),
  );
}

function isOurs(origin: string | undefined): boolean {
  if (!origin || !URL.canParse(origin)) return false;
  return [process.env.APP_URL, process.env.ADMIN_URL].some(
    (own) => own !== undefined && URL.canParse(own) && new URL(own).origin === origin,
  );
}
