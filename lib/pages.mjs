// The portal's pages, built from plain text: every string goes through escapeHtml() before it
// lands in the markup, and no page carries a script, an inline style or an event attribute (the
// CSP would block them anyway). No page ever repeats anything from the request: not the path,
// not a query, not a header.
//
// Every page shows the DEMO banner while DEMO is on (lib/config.mjs). The closed page links no
// stylesheet, so it reads the same even when nothing else about the portal works.

import { DEMO } from './config.mjs';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]);

export const DEMO_TEXT = 'DEMO: made-up businesses and made-up data only. Nothing here is real.';
export const CLOSED_TEXT = 'The portal is closed for now. Please email us as usual.';

/** One whole HTML page from text: a title, a heading and paragraphs. */
export function page({ title, heading = title, paragraphs = [], stylesheet = true }) {
  const lines = [
    '<!DOCTYPE html>',
    '<html lang="en-GB">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow">',
    `<title>${escapeHtml(title)} - JS SPEC // SUPPORT portal</title>`,
  ];
  if (stylesheet) lines.push('<link rel="stylesheet" href="/app.css">');
  lines.push('</head>', '<body>');
  if (DEMO) lines.push(`<p class="demo" role="note">${escapeHtml(DEMO_TEXT)}</p>`);
  lines.push('<main>', '<p class="brand">JS SPEC // SUPPORT</p>', `<h1>${escapeHtml(heading)}</h1>`);
  for (const p of paragraphs) lines.push(`<p>${escapeHtml(p)}</p>`);
  lines.push('</main>', '</body>', '</html>', '');
  return lines.join('\n');
}

export const home = () => page({
  title: 'Customer portal',
  heading: 'Your support, in one place',
  paragraphs: [
    'This is where JS Spec SERVICES customers will see their tickets and how each one is going, their Care plan, their sites and renewals, and any quote waiting for them.',
    'Signing in arrives in a later version. Until then, please email us as usual.',
  ],
});

export const closed = () => page({
  title: 'Closed for now',
  heading: 'The portal is closed for now',
  paragraphs: ['Please email us as usual.'],
  stylesheet: false,
});

export const notFound = () => page({ title: 'Not found', paragraphs: ['There is nothing at this address.'] });
export const notAllowed = () => page({ title: 'Not allowed', paragraphs: ['This page can only be read.'] });
export const wrongAddress = () => page({ title: 'Wrong address', paragraphs: ['This address is not the JS Spec support portal.'], stylesheet: false });
export const broken = () => page({ title: 'Something went wrong', paragraphs: ['Please try again in a moment, or email us as usual.'], stylesheet: false });
