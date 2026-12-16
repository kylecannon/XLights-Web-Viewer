// The page's legal notices (GPL-3.0 sections 0 and 5(d)), in one small line on
// the open screen and in the keys sheet: who holds the copyright, that the
// viewer comes with no warranty, that anyone may share and change it under the
// GPL-3.0, and the licences of what it bundles or ports. The site ships no
// source and is deployed privately until it is released (README "Private
// until release"). The two files are written by the build next to index.html
// (tools/check-dist.ts names them and checks both ends), so the relative links
// work wherever dist/ is hosted.

export const COPYRIGHT = '© 2026 Kyle Cannon';
export const LICENSE_HREF = './LICENSE.txt';
export const THIRD_PARTY_HREF = './THIRD-PARTY-LICENSES.txt';

export function Notices({ className }: { className?: string }) {
  const out = { target: '_blank', rel: 'noopener noreferrer' } as const;
  return (
    <p className={className ? `notices ${className}` : 'notices'}>
      {COPYRIGHT}, with code from xLights and others. Free software: share and change it under the{' '}
      <a href={LICENSE_HREF} {...out}>
        GPL-3.0
      </a>
      . No warranty.{' '}
      <a href={THIRD_PARTY_HREF} {...out}>
        Copyrights and third-party licences
      </a>
    </p>
  );
}
