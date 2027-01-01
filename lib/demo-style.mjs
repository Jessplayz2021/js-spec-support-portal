// Loaded with the existing same-origin stylesheet on the demo project only.
export const DEMO_CSS = `
.preview {
  --panel: #fff; --line: #dce4e3; --soft: #f2f6f6; --focus: #147375; --pill: #124489;
  --blue: #eaf3ff; --sand: #fff0d8; --brown: #864400; --mint: #dbf5e8; --forest: #0d674b;
  color: #132e33; background: #f2f6f6; --muted: #4e6067;
}
@media (prefers-color-scheme: dark) {
  .preview {
    --panel: #142429; --line: #31454a; --soft: #1b3137; --focus: #6ddbcc; --pill: #aed5ff;
    --blue: #1e3859; --sand: #49351b; --brown: #ffd394; --mint: #17453c; --forest: #89ecc7;
    color: #edf5f5; background: #0d181b; --muted: #b2c3c7;
  }
}
.preview { overflow-wrap: anywhere; }
.preview .demo { font-size: .82rem; color: var(--demo-fg); }
.preview main, .preview header { width: 94%; max-width: 69rem; margin: auto; padding: 0; }
.preview header, .preview nav { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; }
.preview header { padding: .75rem 0; gap: .3rem; }
.preview header strong { letter-spacing: -.04em; font-size: 1.15rem; font-weight: 850; }
.preview header span { color: var(--focus); margin: 0 .18em; }
.preview nav { gap: clamp(.7rem, 3vw, 2rem); }
.preview a { color: inherit; font-weight: 650; font-size: .9rem; }
.preview nav a { padding: .75rem 0; text-decoration: none; }
.preview a:hover, .preview summary:hover { color: var(--focus); text-decoration: underline; }
.preview :focus-visible, .preview input:focus-visible + span { outline: 3px solid var(--focus); outline-offset: 2px; }
.preview .sr, .preview input, .preview .skip:not(:focus) { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); }
.preview .skip:focus { padding: .6rem; display: inline-block; }
.preview .intro {
  border-radius: 1.2rem; color: white; background: linear-gradient(110deg,#11373d,#12655c);
  padding: 2rem 2.1rem; position: relative; overflow: hidden; isolation: isolate;
}
.preview .intro svg { position: absolute; height: 100%; max-width: 34%; bottom: 0; right: 1rem; z-index: -1; }
.preview .intro > :not(svg) { max-width: 65%; }
.preview .account { font-size: .88rem; font-weight: 700; color: #9aefcc; }
.preview h1 { font-size: clamp(1.8rem, 3.6vw, 2.6rem); margin: .36rem 0 .65rem; text-wrap: balance; letter-spacing: -.04em; }
.preview p { margin: 0; font-size: .9rem; color: var(--muted); }
.preview .intro p { color: #d1e5e5; }
.preview .grid { margin: 1.3rem 0; grid-template-columns: minmax(0, 1.95fr) minmax(18rem, 1fr); align-items: start; }
.preview .grid, .preview .side { display: grid; gap: 1.3rem; }
.preview .card { background: var(--panel); border: 1px solid var(--line); border-radius: 1rem; padding: 1.4rem 1.6rem; scroll-margin: 1rem; }
.preview h2 { font-size: 1.3rem; margin: 0; letter-spacing: -.025em; }
.preview h3 { font-size: 1rem; margin: 0 0 .5rem; }
.preview small { font-size: .82rem; font-weight: 500; color: var(--muted); display: block; letter-spacing: 0; }
.preview fieldset { display: none; }
@supports selector(:has(*)) {
  .preview fieldset { display: flex; flex-wrap: wrap; border: none; padding: 0; margin: 1rem 0; gap: .4rem; min-width: 0; }
  .preview label { cursor: pointer; position: relative; }
  .preview label span { display: flex; gap: .45rem; align-items: center; background: var(--soft); padding: .6rem .95rem; border-radius: .65rem; min-height: 44px; font-size: .9rem; font-weight: 650; }
  .preview label:hover span { text-decoration: underline; }
  .preview input:checked + span { color: var(--panel); background: var(--focus); box-shadow: inset 0 -3px 0 #0002; }
  @media (forced-colors: active) { .preview input:checked + span { border: 2px solid Highlight; } }
  .preview label b { font-variant-numeric: tabular-nums; }
  .requests:has([value=open]:checked) .done, .requests:has([value=done]:checked) .open { display: none; }
}
.preview details { border-top: 1px solid var(--line); }
.preview summary { cursor: pointer; list-style: none; display: flex; align-items: center; gap: .7rem; min-height: 44px; padding: .8rem 0; font-weight: 650; font-size: .95rem; }
.preview summary::-webkit-details-marker { display: none; }
.preview summary::after {
  content: ""; border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(45deg);
  flex: none; width: .45rem; height: .45rem; margin: -.18rem .3rem 0 auto;
}
.preview [open] summary::after { transform: rotate(-135deg); margin-top: .25rem; }
.ticket summary { display: grid; grid-template-columns: 1fr auto auto; gap: 1.4rem; padding: 1.2rem 0; }
.ticket summary strong { display: block; margin-top: .25rem; font-size: 1.04rem; }
.ticket .status { font-size: .8rem; padding: .26rem .75rem; border-radius: 2rem; background: var(--blue); color: var(--pill); }
.review .status { background: var(--sand); color: var(--brown); }
.done .status { background: var(--mint); color: var(--forest); }
.history { padding: .5rem 0 1.3rem; }
.history ol { border-left: 1px solid var(--line); margin: 1rem 0 1.3rem .4rem; list-style: none; padding: 0; }
.history li { margin-bottom: 1rem; padding-left: 1rem; position: relative; }
.history li::before { content: ""; position: absolute; left: -.33rem; top: .48rem; height: .56rem; width: .56rem; border-radius: 50%; background: var(--focus); }
.history li time { font-size: .85rem; font-weight: 700; }
.quote { background: var(--soft); border-radius: .8rem; padding: 1.1rem; }
.quote p, .quote small { margin-top: .4rem; }
.plan h2 { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
.plan b { font-size: 2.2rem; color: var(--focus); letter-spacing: -.04em; }
.plan meter { width: 100%; height: 1rem; display: block; margin: 0 0 1rem; }
.plan meter::-webkit-meter-bar { background: var(--soft); border: none; }
.plan meter::-webkit-meter-optimum-value { background: var(--focus); }
.plan summary { padding-bottom: 0; }
.plan details p, .preview #help details p { padding: .6rem 0 1rem; max-width: 70ch; }
.services div, .preview #help h2 { padding: .8rem 0; }
.services div:last-child { border-top: 1px solid var(--line); padding-bottom: 0; }
.preview #help { margin-bottom: 3rem; }
.preview #help h2 { padding-top: 0; }
@media (max-width: 58rem) {
  .preview .intro svg { display: none; }
  .preview .intro > :not(svg) { max-width: none; }
  .preview .grid, .preview .side { gap: 1rem; grid-template-columns: 1fr; }
  .preview .grid { margin: 1rem 0; }
}
@media (max-width: 38rem) {
  .preview .card, .preview .intro { padding: 1.1rem; }
  .preview header { justify-content: center; gap: 0; padding-bottom: 0; }
  .preview nav { width: 100%; justify-content: space-evenly; }
  .preview label span { font-size: .84rem; padding: .5rem .6rem; }
  .ticket summary { grid-template-columns: 1fr auto; gap: .45rem; padding: .9rem 0; }
  .ticket .status { justify-self: start; }
  .ticket summary::after { grid-area: 1 / 2 / 3; }
}
`;
