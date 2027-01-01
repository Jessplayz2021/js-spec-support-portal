// A fixed, fictional snapshot for design review. It never comes from a request or D1.
// Exercise the actual snapshot contract, even for these examples. Never print internal IDs.
import { DEMO_TEXT, escapeHtml as esc } from './pages.mjs';
import { checkSnapshot } from './snapshot.mjs';

const id = (kind, n) => kind + '_' + String(n).padStart(32, '0');
const ticket = (n, title, status, updated_at) => ({ id: id('tk', n), ref: 'SUP-00' + n, title, status, updated_at });
const event = (n, number, at, text) => ({ id: id('ev', n), ticket_id: id('tk', number), at, text });

const example = () => checkSnapshot({
  tenant: {
    name: 'Example Bakery Ltd', plan_tier: 'care-pro', allowance_month: '2026-06',
    allowance_minutes: 60, allowance_used_minutes: 20,
    response_promise: 'We reply between 6pm and 8pm on working days. If you email after 7pm or on a weekend or bank holiday, expect a reply the next working day.',
  },
  people: [],
  tickets: [
    ticket(15, 'Add a wedding cake gallery', 'quote-sent', '2026-06-18T18:15:00Z'),
    ticket(14, 'Menu overlaps on smaller screens', 'in-progress', '2026-06-18T17:40:00Z'),
    ticket(12, 'Update Saturday opening hours', 'resolved', '2026-06-16T17:05:00Z'),
  ],
  ticket_events: [
    event(1, 15, '2026-06-17T14:45:00Z', 'We received your request for a new gallery.'),
    event(2, 15, '2026-06-18T18:15:00Z', 'We sent a quote for your review. Work is on hold until you approve it.'),
    event(3, 14, '2026-06-17T13:02:00Z', 'We received your report about the mobile menu.'),
    event(4, 14, '2026-06-18T17:40:00Z', 'We reproduced the overlap on a small phone. Next we’ll test a new layout.'),
    event(5, 12, '2026-06-16T17:05:00Z', 'We changed the Saturday hours and checked them on the published contact page.'),
  ],
  assets: [
    { id: id('as', 1), name: 'Bakery website', address: 'bakery.example', kind: 'website' },
    { id: id('as', 2), name: 'Domain name', kind: 'domain', renews_on: '2026-11-04', paid_by: 'customer' },
  ],
  quotes: [{
    id: id('qu', 1), ticket_id: id('tk', 15), version: 1, title: 'Wedding cake gallery',
    scope: 'One gallery page with up to 12 photos you supply.', exclusions: 'Photography and copywriting.',
    price_pence: 7500, valid_until: '2026-06-30', state: 'sent', hash: 'a'.repeat(64), sent_at: '2026-06-18T18:15:00Z',
  }],
});

const stamp = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London',
});
const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const time = (iso) => `<time datetime="${esc(iso)}">${esc((iso.includes('T') ? stamp : day).format(new Date(iso)))}</time>`;

function quoteBox(q) {
  return `<section class="quote">
    <h3>${esc(q.title)} · v${esc(q.version)}</h3>
    <p><strong>£${esc((q.price_pence / 100).toFixed(2))}</strong> · Valid until ${time(q.valid_until)}</p>
    <p>${esc(q.scope)}</p>
    <p><b>Excluded</b> · ${esc(q.exclusions)}</p>
    <small>Sample quote only. You can’t approve it here.</small>
  </section>`;
}

function requestRow(sample, t, label, group) {
  const updates = sample.ticket_events.filter((e) => e.ticket_id === t.id);
  const quote = sample.quotes.find((q) => q.ticket_id === t.id);
  return `<details class="ticket ${group}">
    <summary>
      <span class="identity"><small>${esc(t.ref)} · ${time(t.updated_at)}</small><strong>${esc(t.title)}</strong></span>
      <span class="status">${esc(label)}</span>
    </summary>
    <div class="history">
      <h3>Request history</h3>
      <ol>${updates.map(e => `<li>${time(e.at)}<p>${esc(e.text)}</p></li>`).join('')}</ol>
      ${quote ? quoteBox(quote) : ''}
    </div>
  </details>`;
}

function requests(sample) {
  const groups = { 'in-progress': ['In progress', 'open'], 'quote-sent': ['Review quote', 'open review'], resolved: ['Resolved', 'done'] };
  const counts = { all: sample.tickets.length, open: 0, done: 0 };
  const rows = sample.tickets.map(t => {
    const [label, group] = groups[t.status];
    counts[group === 'done' ? 'done' : 'open']++;
    return requestRow(sample, t, label, group);
  });
  return `<section class="requests card" id="requests" aria-labelledby="requests-h">
    <h2 id="requests-h">Your requests</h2>
    <fieldset>
      <legend class="sr">Filter by request status</legend>
      ${[['all', 'All'], ['open', 'Open'], ['done', 'Resolved']].map(([key, name]) =>
        `<label><input type="radio" name="show" value="${key}"${key === 'all' ? ' checked' : ''}>
        <span>${name} <b>${counts[key]}</b></span></label>`).join('')}
    </fieldset>
    ${rows.join('')}
  </section>`;
}

function plan(sample) {
  const { allowance_minutes: total, allowance_used_minutes: used, response_promise, plan_tier, allowance_month } = sample.tenant;
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const planName = { 'care-pro': 'Care Pro', care: 'Care' }[plan_tier];
  return `<section class="card plan" id="plan" aria-labelledby="plan-h">
    <h2 id="plan-h">${esc(planName)} <small>${esc(month.format(new Date(allowance_month + '-01')))}</small></h2>
    <p><b>${total - used}</b> of ${total} min left</p>
    <meter min="0" max="${total}" value="${total - used}" aria-label="Care minutes remaining"></meter>
    <details><summary>When will I hear back?</summary><p>${esc(response_promise)} These times cover our first reply. Repairs can take longer.</p></details>
  </section>
  <section class="card services" id="services" aria-labelledby="services-h">
    <h2 id="services-h">Your services</h2>
    ${sample.assets.map(a => `<div><strong>${esc(a.name)}</strong>
      <p>${a.renews_on ? `Renews ${time(a.renews_on)}${a.paid_by === 'customer' ? ' · You pay' : ''}` : esc(a.address)}</p></div>`).join('')}
  </section>`;
}

export function demoPage() {
  const sample = example();
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Customer demo · JS SPEC // SUPPORT</title>
<link rel="stylesheet" href="/app.css">
</head>
<body class="preview">
<a href="#requests" class="skip">Skip to requests</a>
<p class="demo" role="note">${esc(DEMO_TEXT)}</p>
<header>
  <strong>JS SPEC <span>//</span> SUPPORT</strong>
  <nav aria-label="Customer portal"><a href="#requests">Requests</a><a href="#plan">Plan &amp; services</a><a href="#help">Help</a></nav>
</header>
<main>
  <div class="intro">
    <svg viewBox="0 0 350 180" aria-hidden="true" fill="none" stroke="#8fdccb" stroke-width="2" stroke-linejoin="round">
      <circle cx="175" cy="168" r="147" fill="#205f59" stroke="#448077"/>
      <circle cx="175" cy="168" r="125" stroke="#448077"/>
      <path d="M34 163h280M51 155h38m171 0h36M110 65V38q0-8 8-8h113q8 0 8 8v27M97 94v68h155V94" fill="#0d393b"/>
      <path d="M110 60h129l28 33H82z" fill="#a7f5cd"/>
      <path d="M82 93q12 24 26 0 13 24 26 0 13 24 26 0 13 24 26 0 13 24 26 0 13 24 26 0 15 24 29 0" fill="#9ceac2"/>
      <path d="M111 115h35v47h-35zM159 115h79v32h-79zM198 115v32M111 132h35M176 119l-9 9m14-3-8 8"/>
      <path d="M151 49q22-23 47 0q-23 8-47 0zM140 145h1" fill="#ffd18d" stroke="#ffd18d"/>
      <path d="M172 38l-4 7m14-7-4 7" stroke="#155353"/>
      <path d="M53 74h14m-7-7v14m214-40h18m-9-9v18m10 61h11m-5-6v12" stroke="#ffd18d"/>
    </svg>
    <div class="account">${esc(sample.tenant.name)}</div>
    <h1>Your support, in one place</h1>
    <p>Sample view from 18 June 2026, 19:30 UK time. No live updates.</p>
  </div>
  <div class="grid">${requests(sample)}<div class="side">${plan(sample)}</div></div>
  <section id="help" class="card" aria-labelledby="help-h">
    <h2 id="help-h">Help with your support</h2>
    <details><summary>How do I check a request?</summary>
      <p>Choose a request to see its history, the next step and any quote. Times are in the UK. If an update looks out of date, email us with the request number.</p>
    </details>
    <details><summary>How do I ask for help?</summary>
      <p>This preview is read-only. Email us as usual and tell us which service is affected, what happened and how it affects your business. Keep passwords and payment details out of your email.</p>
    </details>
  </section>
</main>
</body>
</html>`;
}
