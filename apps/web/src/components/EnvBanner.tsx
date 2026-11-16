'use client';

import { useEffect, useState } from 'react';

import type { EnvStatus } from '../lib/deps';
import { fill, Notice, useStrings } from './ui';

// Shown only when something is missing from .env or PATH (or recorded answers are being replayed); silent otherwise.
// It loads after the page and never holds up the composer (UX3.1).

export function EnvBanner() {
  const { t } = useStrings();
  const [status, setStatus] = useState<EnvStatus | undefined>();
  useEffect(() => {
    void fetch('/api/local/env')
      .then((response) => response.json())
      .then((data) => {
        setStatus(data as EnvStatus);
      })
      .catch(() => undefined);
  }, []);
  if (status === undefined) {
    return null;
  }
  const lines: string[] = [];
  if (status.mock) {
    lines.push(t.env.mock);
  } else if (status.ai.length > 0) {
    lines.push(fill(t.env.ai, { vars: status.ai.join(', ') }));
  }
  if (status.capture.length > 0) {
    lines.push(fill(t.env.capture, { vars: status.capture.join(', ') }));
  }
  if (status.tools.length > 0) {
    lines.push(fill(t.env.tools, { tools: status.tools.join(', ') }));
  }
  if (status.slow.length > 0) {
    lines.push(fill(t.env.slow, { checks: status.slow.join(', ') }));
  }
  if (lines.length === 0) {
    return null;
  }
  return (
    <div className="mb-6 space-y-2">
      {lines.map((line) => (
        <Notice key={line}>{line}</Notice>
      ))}
    </div>
  );
}
