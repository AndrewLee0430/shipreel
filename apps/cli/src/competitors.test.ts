import type { LlmClient, LlmRequest } from '@shipreel/ai';
import type { UrlCapture } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { discoverCompetitors, discoveryReport, EXPERIMENT_PRODUCTS } from './competitors.js';

// The competitor-discovery experiment (S7-W4 C) with a fake model and fake captures: the request is grounded in a web
// search, competitors are captured at their home pages, a blocked capture is reported as blocked, and the report lists
// every product for the founder to judge without judging it.

const page = (url: string, title: string): UrlCapture =>
  ({
    status: 'ok',
    url,
    pages: [
      {
        url,
        title,
        text: 'Simple, privacy-friendly web analytics.',
        description: 'Lightweight analytics',
        headings: ['Simple analytics'],
        screenshots: { desktop: 'd.png', mobile: 'm.png' },
      },
    ],
    brand: { colors: ['#5850ec'], font: { family: 'Inter', source: 'google' }, origin: 'url' },
    skipped: [],
  }) as unknown as UrlCapture;

describe('competitor discovery (experiment)', () => {
  it('captures the product, asks with a web search, captures each competitor home page', async () => {
    const requests: LlmRequest<unknown>[] = [];
    const client: LlmClient = {
      complete: <T>(request: LlmRequest<T>) => {
        requests.push(request);
        return Promise.resolve({
          data: request.schema.parse({
            competitors: [
              {
                name: 'Fathom',
                url: 'https://usefathom.com/pricing',
                evidence: 'Privacy-first web analytics for site owners, like Plausible.',
                source: 'https://example.org/plausible-vs-fathom',
              },
              {
                name: 'Simple Analytics',
                url: 'https://www.simpleanalytics.com',
                evidence: 'Cookie-free analytics | sold to the same small teams.',
                source: '',
              },
              {
                name: 'Umami',
                url: 'https://umami.is/docs',
                evidence: 'Open-source, privacy-focused web analytics.',
                source: '',
              },
            ],
            note: '',
          }),
          call: {
            task: request.task,
            role: request.role,
            model: 'anthropic/claude-sonnet-5.5',
            promptVersion: request.promptVersion,
            inputTokens: 3000,
            outputTokens: 200,
            costUsd: 0.0231,
            latencyMs: 4000,
            attempts: 1,
            mocked: false,
          },
        });
      },
    };
    const captured: string[] = [];
    const run = await discoverCompetitors('https://plausible.io', '/tmp/x', {
      client,
      capture: (url) => {
        captured.push(url);
        if (url.includes('umami')) {
          // A capture that throws (ragic.com 2026-11-10: the logo screenshot timed out) fails alone.
          return Promise.reject(
            new Error(
              'locator.screenshot: Timeout 30000ms exceeded.\nCall log: element is not stable',
            ),
          );
        }
        return Promise.resolve(
          url.includes('simpleanalytics')
            ? {
                status: 'blocked',
                url,
                reason: 'challenge',
                title: 'Just a moment...',
              }
            : page(url, url.includes('plausible') ? 'Plausible Analytics' : 'Fathom Analytics'),
        );
      },
      log: () => undefined,
    });
    // The search asks for alternatives and leaves the product's own site out (v1's search found only its pages).
    expect(requests[0]).toMatchObject({
      task: 'competitors',
      promptVersion: 'v2',
      role: 'writer',
      user: [
        {
          type: 'text',
          text: 'Direct competitors and alternatives to Plausible Analytics (plausible.io)',
        },
      ],
      webSearch: {
        engine: 'exa',
        maxResults: 8,
        excludeDomains: ['plausible.io', 'www.plausible.io'],
      },
    });
    expect(requests[0]?.system).toContain('direct competitors');
    expect(requests[0]?.system).toContain('Title: Plausible Analytics');
    // Competitors are captured at their home pages.
    expect(captured).toEqual([
      'https://plausible.io',
      'https://usefathom.com',
      'https://www.simpleanalytics.com',
      'https://umami.is',
    ]);
    expect(run.competitors.map((found) => [found.name, found.url, found.capture])).toEqual([
      ['Fathom', 'https://usefathom.com', { ok: true, title: 'Fathom Analytics' }],
      [
        'Simple Analytics',
        'https://www.simpleanalytics.com',
        { ok: false, reason: 'blocked: challenge (Just a moment...)' },
      ],
      [
        'Umami',
        'https://umami.is',
        { ok: false, reason: 'capture failed: locator.screenshot: Timeout 30000ms exceeded.' },
      ],
    ]);
    expect(run.usd).toBe(0.0231);

    const report = discoveryReport(
      [
        run,
        {
          ...run,
          productUrl: 'https://ragic.com',
          product: { ok: false, reason: 'blocked: robots' },
          competitors: [],
          note: 'Only one direct competitor found.',
        },
      ],
      '2026-11-10',
    );
    expect(report).toContain('## https://plausible.io');
    expect(report).toContain('| Fathom | https://usefathom.com | Privacy-first web analytics');
    expect(report).toContain('blocked: challenge (Just a moment...)');
    expect(report).toContain('Cookie-free analytics / sold to the same small teams.');
    expect(report).toContain('capture failed: locator.screenshot: Timeout 30000ms exceeded. | |');
    expect(report).toContain('Product page not captured (blocked: robots)');
    expect(report).toContain('Note: Only one direct competitor found.');
    expect(report).toContain('Total US$0.0462');
    expect(report).toContain('The founder judges it');
    expect(EXPERIMENT_PRODUCTS).toEqual([
      'https://plausible.io',
      'https://usefathom.com',
      'https://ragic.com',
      'https://typefully.com',
    ]);
  });
});
