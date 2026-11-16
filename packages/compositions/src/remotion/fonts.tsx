import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/800.css';
import '@fontsource/noto-serif/400.css';
import '@fontsource/noto-serif/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import '@fontsource/noto-sans-tc/400.css';
import '@fontsource/noto-sans-tc/700.css';

import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { cancelRender, continueRender, delayRender } from 'remotion';

import { FONT_FAMILIES } from '../theme.js';

// Fonts ship inside the bundle (@fontsource woff2 files), so rendering never touches the network and the
// same fonts are used on every machine. Rendering waits until every face needed by the text has loaded.

const FACES: readonly (readonly [string, readonly number[]])[] = [
  [FONT_FAMILIES.sans, [400, 600, 800]],
  [FONT_FAMILIES.serif, [400, 700]],
  [FONT_FAMILIES.mono, [400, 700]],
  [FONT_FAMILIES.cjk, [400, 700]],
];

export function FontGate({ texts, children }: { texts: readonly string[]; children: ReactNode }) {
  const [handle] = useState(() => delayRender('Loading bundled fonts'));
  const sample = texts.join(' ') || 'ShipReel';
  useEffect(() => {
    const loads = FACES.flatMap(([family, weights]) =>
      weights.map((weight) => document.fonts.load(`${String(weight)} 48px "${family}"`, sample)),
    );
    Promise.all(loads)
      .then(() => document.fonts.ready)
      .then(() => {
        continueRender(handle);
      })
      .catch((error: unknown) => {
        cancelRender(error instanceof Error ? error : new Error(String(error)));
      });
  }, [handle, sample]);
  return <>{children}</>;
}
