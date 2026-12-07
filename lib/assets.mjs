// The portal's stylesheet, served at /app.css by lib/app.mjs. It lives in code rather than as a
// static file so it gets the same address check, kill switch and headers as every page.
// No @import, no url(): nothing is fetched from anywhere else.

export const APP_CSS = `:root {
  color-scheme: light dark;
  --bg: #f7f8fa;
  --fg: #1b1f24;
  --muted: #59636e;
  --accent: #1f6f5c;
  --demo-bg: #fff4d6;
  --demo-fg: #5c4400;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #111417; --fg: #e8eaed; --muted: #a3acb6; --accent: #6fdcc0; --demo-bg: #3d3000; --demo-fg: #ffe08a; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); }
.demo { margin: 0; padding: 0.6rem 1rem; background: var(--demo-bg); color: var(--demo-fg); font-weight: 600; text-align: center; }
main { max-width: 40rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
.brand { margin: 0 0 0.5rem; color: var(--accent); font-weight: 700; letter-spacing: 0.08em; font-size: 0.85rem; }
h1 { margin: 0 0 1rem; font-size: 1.6rem; line-height: 1.25; }
p { margin: 0 0 1rem; }
`;
