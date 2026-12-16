// One small line: the viewer's licence, where its source is, and the licences
// of what it bundles. On the open screen and in the keys sheet. The two files
// are written by the build (vite.config.ts) next to index.html, so the
// relative links work wherever dist/ is hosted.

import { SOURCE_CODE_URL } from '../source-code.ts';

export const LICENSE_HREF = './LICENSE.txt';
export const THIRD_PARTY_HREF = './THIRD-PARTY-LICENSES.txt';

export function Notices({ className }: { className?: string }) {
  const out = { target: '_blank', rel: 'noopener noreferrer' } as const;
  return (
    <p className={className ? `notices ${className}` : 'notices'}>
      Free software under the{' '}
      <a href={LICENSE_HREF} {...out}>
        GPL-3.0
      </a>
      , with code ported from xLights.{' '}
      <a href={SOURCE_CODE_URL} {...out}>
        Source code
      </a>
      {' · '}
      <a href={THIRD_PARTY_HREF} {...out}>
        Third-party licences
      </a>
    </p>
  );
}
