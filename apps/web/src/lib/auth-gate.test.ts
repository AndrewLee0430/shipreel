import { describe, expect, it } from 'vitest';

import { acceptsPending, decide, gateOf } from './auth-gate';

// What the proxy does with a request (S7-W5, C3): a signed-out page request goes to sign-in, a signed-out API request
// gets 401, the sign-in pages, the Clerk webhook and the UX3 founder tool pass without a session.

describe('auth gate', () => {
  it('sends a signed-out request for any UX4 page to sign-in', () => {
    for (const path of [
      '/',
      '/create',
      '/angles/research-1',
      '/kits/kit-1',
      '/kits/kit-1/results',
      '/welcome',
    ]) {
      expect(decide(path, false), path).toBe('sign-in');
      expect(decide(path, true), path).toBe('pass');
    }
  });

  it('answers a signed-out request for any UX4 API route with 401', () => {
    for (const path of [
      '/api/kits',
      '/api/kits/kit-1',
      '/api/kits/kit-1/edits',
      '/api/kits/kit-1/frames',
      '/api/kits/kit-1/frames/0',
      '/api/kits/kit-1/zip',
      '/api/kits/kit-1/files/video-16x9-en-a.mp4',
      '/api/kits/kit-1/logo',
      '/api/kits/kit-1/preview',
      '/api/kits/kit-1/render',
      '/api/uploads/signed',
      '/api/uploads/signed/recording-1',
      '/api/uploads/signed/recording-1/complete',
      '/api/brand',
      '/api/brand/brand-1',
      '/api/brand/brand-1/logo',
      '/api/research',
      '/api/research/research-1',
      '/api/turns',
      '/api/uploads',
      '/api/env',
      '/api/anything-new',
    ]) {
      expect(decide(path, false), path).toBe('unauthorized');
      expect(decide(path, true), path).toBe('pass');
    }
  });

  it('lets the sign-in pages, the webhook and the UX3 founder tool through without a session', () => {
    for (const path of [
      '/local',
      '/sign-in',
      '/sign-in/factor-one',
      '/sign-up',
      '/sign-up/verify-email-address',
      '/api/webhooks/clerk',
      '/api/local/turns',
      '/api/local/uploads',
      '/api/local/env',
      '/api/local/kits/kit-1',
      '/api/local/kits/kit-1/files/video-16x9-en-a.mp4',
      '/api/local/kits/kit-1/logo',
      '/api/local/research/research-1',
    ]) {
      expect(gateOf(path), path).toBe('public');
      expect(decide(path, false), path).toBe('pass');
    }
  });

  it('does not mistake a longer path for a public one', () => {
    expect(gateOf('/api/uploads/signed')).toBe('api');
    expect(gateOf('/localhost')).toBe('page');
    expect(gateOf('/local/other')).toBe('page');
    expect(gateOf('/api/localhost')).toBe('api');
    expect(gateOf('/sign-in-help')).toBe('page');
  });

  it('takes a session still waiting for its workspace only on /welcome', () => {
    expect(acceptsPending('/welcome')).toBe(true);
    expect(acceptsPending('/create')).toBe(false);
    expect(acceptsPending('/api/kits')).toBe(false);
  });
});
