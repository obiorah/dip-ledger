import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// NFR-13: the browser's half, with the SDK's own sender and a stand-in for the network.

const sent: string[] = [];
const settings = {
  dsn: 'https://public@errors.example.com/3',
  app: 'web',
  release: 'abc1234',
  environment: 'staging',
};
const wait = () => new Promise((done) => setTimeout(done, 20));

beforeEach(() => {
  sent.length = 0;
  vi.resetModules();
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
    sent.push(String(body));
    return new Response('{}');
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('NFR-13 errors of the pages', () => {
  it('NFR-13 a page that failed is reported, without what the message quotes', async () => {
    const { startErrorReports, reportPageError } = await import('./browser.js');
    startErrorReports(settings);
    reportPageError(new TypeError('Cannot show Bisi Adeyemi, ₦12,500 and 08031234567'));
    await wait();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Bisi|Adeyemi|12,500|0803/);
    expect(sent[0]).toContain('"infer_ip":"never"');
    const event = JSON.parse(sent[0]!.trim().split('\n').at(-1)!) as object;
    expect(event).toMatchObject({
      release: 'abc1234',
      environment: 'staging',
      tags: { app: 'web' },
      exception: { values: [{ type: 'TypeError' }] },
    });
    expect(Object.keys(event)).not.toContain('request');
    expect(Object.keys(event)).not.toContain('breadcrumbs');
  });

  it('NFR-13 a visitor without a connection is not an error of ours', async () => {
    const { startErrorReports, reportPageError } = await import('./browser.js');
    startErrorReports(settings);
    reportPageError(new TypeError('Failed to fetch'));
    await wait();
    expect(sent).toHaveLength(0);
  });

  it('NFR-13 without an address it does nothing', async () => {
    const { startErrorReports, reportPageError } = await import('./browser.js');
    startErrorReports({ ...settings, dsn: '' });
    reportPageError(new Error('x'));
    await wait();
    expect(sent).toHaveLength(0);
  });
});
