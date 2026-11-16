import { describe, expect, it } from 'vitest';

import { detectBlocked } from './blocked.js';

const page = (httpStatus: number | undefined, title: string, html = '<html></html>') => ({
  httpStatus,
  title,
  html,
});

describe('detectBlocked', () => {
  it('reports HTTP 403 and 503 as blocked', () => {
    expect(detectBlocked(page(403, 'Forbidden'))).toEqual({
      reason: 'http_status',
      detail: 'HTTP 403',
    });
    expect(detectBlocked(page(503, 'Service Unavailable'))).toEqual({
      reason: 'http_status',
      detail: 'HTTP 503',
    });
  });

  it.each([
    'Just a moment...',
    'Attention Required! | Cloudflare',
    'Access Denied',
    'Verify you are human',
    'DDoS-Guard',
  ])('reports challenge title "%s"', (title) => {
    expect(detectBlocked(page(200, title))?.reason).toBe('challenge');
  });

  it.each([
    '<script>window._cf_chl_opt={}</script>',
    '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>',
    '<script src="https://geo.captcha-delivery.com/captcha/"></script>',
    '<div id="px-captcha"></div>',
    '<script src="/_Incapsula_Resource?SWJIYLWA"></script>',
  ])('reports challenge markup %s', (html) => {
    expect(detectBlocked(page(200, 'Acme', html))?.reason).toBe('challenge');
  });

  it('reports other error statuses as navigation errors, never as pages', () => {
    expect(detectBlocked(page(404, 'Not found'))).toEqual({
      reason: 'navigation_error',
      detail: 'HTTP 404',
    });
    expect(detectBlocked(page(500, 'Oops'))?.reason).toBe('navigation_error');
  });

  it('passes ordinary pages, including ones that mention captcha in a form', () => {
    expect(detectBlocked(page(200, 'Acme Analytics — pricing'))).toBeUndefined();
    expect(
      detectBlocked(page(200, 'Contact us', '<form><div class="g-recaptcha"></div></form>')),
    ).toBeUndefined();
  });
});
