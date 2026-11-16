import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';

import type { MediaTools } from '@shipreel/media';
import { runTool } from '@shipreel/media';

import { inputPath, loadCase } from '../case.js';
import { readRun } from '../runner/budget.js';
import { readReviews, winRate } from '../report/report.js';
import { RunError } from '../runner/run.js';
import {
  candidateOnLeft,
  judgeVerdicts,
  loadRunKit,
  readCalibration,
  readCaseVerdicts,
  saveCalibration,
  saveCaseLabels,
  saveCaseVerdict,
  savePairwiseChoice,
  sideView,
} from './data.js';
import { labelPage, reviewPage } from './page.js';
import { reviewStrings } from './strings.js';

// The local review pages (EVALS §5.4, §6, §5.3): `pnpm eval review <A> <B>` and `pnpm eval label <run>`. Bound to
// 127.0.0.1, no auth, not product UI. Files are served only from the runs' output folders and the cases' recordings.

export interface ReviewServerOptions {
  readonly mode: 'review' | 'label';
  /** review: [baseline, candidate]; label: [run]. */
  readonly runs: readonly string[];
  readonly runsDir: string;
  readonly datasetDir: string;
  readonly labelsDir: string;
  readonly errorAnalysisDir: string;
  readonly tools: MediaTools;
  readonly now: () => Date;
  /** 0 picks a free port. */
  readonly port?: number;
}

export interface ReviewServer {
  readonly url: string;
  readonly close: () => Promise<void>;
}

const TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
};

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const inside = (root: string, path: string): boolean => {
  const base = resolve(root);
  const target = resolve(path);
  return target.startsWith(base + sep);
};

async function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
): Promise<void> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      throw new HttpError(404, 'not found');
    }
    size = info.size;
  } catch {
    throw new HttpError(404, 'not found');
  }
  const type = TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  if (range !== null) {
    const start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
    const end =
      range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      response.writeHead(416, { 'content-range': `bytes */${String(size)}` }).end();
      return;
    }
    response.writeHead(206, {
      'content-type': type,
      'content-length': end - start + 1,
      'content-range': `bytes ${String(start)}-${String(end)}/${String(size)}`,
      'accept-ranges': 'bytes',
    });
    createReadStream(path, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, {
    'content-type': type,
    'content-length': size,
    'accept-ranges': 'bytes',
  });
  createReadStream(path).pipe(response);
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    total += buffer.length;
    if (total > 1_000_000) {
      throw new HttpError(413, 'body too large');
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

const json = (response: ServerResponse, value: unknown): void => {
  response
    .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    .end(JSON.stringify(value));
};

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

export async function startReviewServer(options: ReviewServerOptions): Promise<ReviewServer> {
  const runs = await Promise.all(options.runs.map((name) => readRun(options.runsDir, name)));
  runs.forEach((run, index) => {
    if (run === undefined) {
      throw new RunError(`run "${options.runs[index] ?? ''}" not found in ${options.runsDir}`);
    }
  });
  const saved = runs.filter((run) => run !== undefined);
  const caseIds =
    options.mode === 'review'
      ? [...new Set(saved.flatMap((run) => run.manifest.cases))]
      : (saved[0]?.manifest.cases ?? []);
  const frameDir = await mkdtemp(join(tmpdir(), 'shipreel-frames-'));
  const [first, second] = options.runs;

  const reviewData = async (): Promise<unknown> => {
    const [baseline, candidate] = [first ?? '', second ?? ''];
    const review = (await readReviews(join(options.runsDir, candidate))).find(
      (item) => item.baseline === baseline,
    );
    const cases = [];
    for (const caseId of caseIds) {
      const loaded = await loadCase(caseId, options.datasetDir).catch(() => undefined);
      const views = {
        baseline: sideView(baseline, caseId, await loadRunKit(options.runsDir, baseline, caseId)),
        candidate: sideView(
          candidate,
          caseId,
          await loadRunKit(options.runsDir, candidate, caseId),
        ),
      };
      const candidateLeft = candidateOnLeft(caseId, baseline, candidate);
      const winner = review?.choices.find((choice) => choice.caseId === caseId);
      const pick =
        winner === undefined
          ? undefined
          : winner.winner === 'tie'
            ? 'tie'
            : (winner.winner === 'candidate') === candidateLeft
              ? 'left'
              : 'right';
      cases.push({
        caseId,
        note: loaded?.case.note ?? '',
        left: candidateLeft ? views.candidate : views.baseline,
        right: candidateLeft ? views.baseline : views.candidate,
        ...(pick === undefined
          ? {}
          : { pick, reasons: winner?.reasons ?? [], note2: winner?.note ?? '' }),
      });
    }
    const rate = review === undefined ? undefined : winRate(review);
    return {
      cases,
      summary: {
        reviewed: review?.choices.length ?? 0,
        total: caseIds.length,
        ...(rate === undefined ? {} : { winRate: rate }),
      },
    };
  };

  const labelData = async (): Promise<unknown> => {
    const run = first ?? '';
    const results = saved[0]?.results ?? [];
    const verdicts = await readCaseVerdicts(options.errorAnalysisDir, run);
    const cases = [];
    for (const caseId of caseIds) {
      const loaded = await loadCase(caseId, options.datasetDir);
      const judges = [];
      for (const verdict of judgeVerdicts(results, caseId)) {
        const labels = await readCalibration(options.labelsDir, verdict.criterion);
        const label = labels.find(
          (item) => item.run === run && item.caseId === caseId && item.item === verdict.item,
        );
        judges.push({ ...verdict, ...(label === undefined ? {} : { agree: label.agree }) });
      }
      cases.push({
        caseId,
        note: loaded.case.note ?? '',
        tags: loaded.case.tags,
        updateText: loaded.case.input.updateText ?? '',
        labels: loaded.case.labels,
        recording:
          loaded.case.input.recording === undefined ? null : `/input/${encodeURIComponent(caseId)}`,
        kit: sideView(run, caseId, await loadRunKit(options.runsDir, run, caseId)),
        judges,
        verdict: verdicts.find((item) => item.caseId === caseId) ?? null,
      });
    }
    return { run, cases };
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const host = (request.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') {
      throw new HttpError(403, 'localhost only');
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const parts = url.pathname
      .split('/')
      .filter((part) => part !== '')
      .map(decodeURIComponent);
    const method = request.method ?? 'GET';
    if (method === 'GET' && parts.length === 0) {
      const strings = reviewStrings(url.searchParams.get('lang'));
      const lang = url.searchParams.get('lang') === 'zh-TW' ? 'zh-TW' : 'en';
      response
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(
          options.mode === 'review'
            ? reviewPage(strings, lang, [first ?? '', second ?? ''])
            : labelPage(strings, lang, first ?? ''),
        );
      return;
    }
    if (method === 'GET' && parts[0] === 'files' && parts.length >= 4) {
      const [, run, caseId, ...rest] = parts;
      if (!options.runs.includes(run ?? '') || !caseIds.includes(caseId ?? '')) {
        throw new HttpError(404, 'not found');
      }
      const root = join(options.runsDir, run ?? '', 'outputs', caseId ?? '');
      const path = join(root, ...rest);
      if (!inside(root, path)) {
        throw new HttpError(403, 'outside the run');
      }
      await sendFile(request, response, path);
      return;
    }
    if (method === 'GET' && (parts[0] === 'input' || parts[0] === 'frame') && parts.length === 2) {
      const caseId = parts[1] ?? '';
      if (!caseIds.includes(caseId)) {
        throw new HttpError(404, 'not found');
      }
      const loaded = await loadCase(caseId, options.datasetDir);
      const recording = loaded.case.input.recording;
      if (recording === undefined) {
        throw new HttpError(404, 'no recording');
      }
      const source = inputPath(loaded, recording);
      if (parts[0] === 'input') {
        await sendFile(request, response, source);
        return;
      }
      const ms = Math.max(0, Math.round(Number(url.searchParams.get('ms') ?? '0')));
      if (!Number.isFinite(ms)) {
        throw new HttpError(400, 'ms must be a number');
      }
      const out = join(frameDir, caseId, `${String(ms)}.png`);
      await mkdir(join(frameDir, caseId), { recursive: true });
      if (
        !(await stat(out).then(
          () => true,
          () => false,
        ))
      ) {
        await runTool(options.tools.ffmpeg, [
          '-y',
          '-v',
          'error',
          '-ss',
          (ms / 1000).toFixed(3),
          '-i',
          source,
          '-frames:v',
          '1',
          out,
        ]);
      }
      await sendFile(request, response, out);
      return;
    }
    if (method === 'GET' && url.pathname === '/api/review' && options.mode === 'review') {
      json(response, await reviewData());
      return;
    }
    if (method === 'GET' && url.pathname === '/api/label' && options.mode === 'label') {
      json(response, await labelData());
      return;
    }
    if (method === 'POST') {
      const body = (await readBody(request)) as Record<string, unknown>;
      const caseId = asString(body.caseId);
      if (!caseIds.includes(caseId)) {
        throw new HttpError(400, `unknown case "${caseId}"`);
      }
      if (url.pathname === '/api/review' && options.mode === 'review') {
        const pick = asString(body.pick);
        if (pick !== 'left' && pick !== 'right' && pick !== 'tie') {
          throw new HttpError(400, 'pick must be left, right or tie');
        }
        await savePairwiseChoice(
          options.runsDir,
          first ?? '',
          second ?? '',
          {
            caseId,
            pick,
            reasons: Array.isArray(body.reasons)
              ? body.reasons.map(asString).filter((item) => item !== '')
              : [],
            note: asString(body.note),
          },
          options.now(),
        );
        json(response, await reviewData());
        return;
      }
      if (options.mode === 'label' && url.pathname === '/api/labels') {
        const labels = await saveCaseLabels(options.datasetDir, caseId, body.labels).catch(
          (error: unknown) => {
            throw new HttpError(
              400,
              `invalid labels: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        );
        json(response, { labels });
        return;
      }
      if (options.mode === 'label' && url.pathname === '/api/calibration') {
        const verdict = judgeVerdicts(saved[0]?.results ?? [], caseId).find(
          (item) =>
            item.criterion === asString(body.criterion) && item.item === asString(body.item),
        );
        if (verdict === undefined) {
          throw new HttpError(400, 'no such judge verdict in this run');
        }
        json(
          response,
          await saveCalibration(
            options.labelsDir,
            first ?? '',
            caseId,
            verdict,
            body.agree === true,
            options.now(),
          ),
        );
        return;
      }
      if (options.mode === 'label' && url.pathname === '/api/verdict') {
        const overall = asString(body.overall);
        if (overall !== 'publishable' && overall !== 'minor_edits' && overall !== 'unusable') {
          throw new HttpError(400, 'overall must be publishable, minor_edits or unusable');
        }
        await saveCaseVerdict(
          options.errorAnalysisDir,
          first ?? '',
          {
            caseId,
            overall,
            problems: Array.isArray(body.problems)
              ? body.problems.map(asString).filter((item) => item.trim() !== '')
              : [],
          },
          options.now(),
        );
        json(response, { ok: true });
        return;
      }
    }
    throw new HttpError(404, 'not found');
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500;
      if (!response.headersSent) {
        response
          .writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
          .end(error instanceof Error ? error.message : String(error));
      }
    });
  });
  await new Promise<void>((done) => {
    server.listen(options.port ?? 0, '127.0.0.1', done);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => {
          done();
        });
      }),
  };
}
