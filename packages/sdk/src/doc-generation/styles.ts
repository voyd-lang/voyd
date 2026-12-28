export const styles = `
:root {
  color-scheme: light dark;
  --ink: light-dark(#111f35, #e9f2ff);
  --text: light-dark(#394d68, #c4d3eb);
  --dim: light-dark(#586c86, #98acc9);
  --line: light-dark(#dce4ed, #283951);
  --paper: light-dark(#fff, #0d1625);
  --soft: light-dark(#f2f6fb, #152237);
  --accent: light-dark(#1b56bb, #89bbff);
  --tint: light-dark(#e4eeff, #192f53);
  --type: light-dark(#016778, #70dcd7);
  --bar: 4rem;
  --top: var(--bar);
  --gap: clamp(1.75rem, 4vw, 4.25rem);
  --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  scroll-padding-top: calc(var(--top) + 1.5rem);
}
* { box-sizing: border-box }
body { margin: 0; color: var(--ink); background: var(--paper); font: 1rem/1.6 system-ui, sans-serif; overflow-wrap: anywhere }
a { text-decoration: none; color: inherit }
a:hover, button:hover { color: var(--accent) }
:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px }
svg { flex: none }
button, input { border: 0; font: inherit; color: inherit; background: none }
button { cursor: pointer; padding: 0 }
h1,h2,h3,h4 { margin: 0; line-height: 1.3; letter-spacing: -.02em }
h1 { font-size: clamp(2rem, 3.3vw, 3rem); line-height: 1.12; font-weight: 680; letter-spacing: -.03em; margin: .75rem 0 1rem }
h2 { font-size: 1.5rem; display: flex; align-items: center; gap: .6rem }
h3,h4 { font: 600 1.16rem/1.5 var(--mono) }
h4 { font-size: 1rem }
h3 svg,h4 svg { vertical-align: middle; opacity: 0; margin-left: .4rem; color: var(--accent) }
:is(h3,h4) a:is(:hover,:focus-visible) svg, :target > :is(h3,h4) svg { opacity: 1 }

header { position: sticky; top: 0; background: var(--paper); z-index: 4; border-bottom: 1px solid var(--line) }
.bar, .layout { max-width: 94rem; margin: auto; padding: 0 3vw }
.bar, .brand, button, .path, form { display: flex; align-items: center; gap: .6rem }
.bar { height: var(--bar) }
.brand { font-weight: 750; font-size: 1.35rem; letter-spacing: -.05em }
.label { color: var(--text); margin-left: .55rem; padding-left: 1.1rem; border-left: 1px solid var(--line); font-size: .94rem; font-weight: 500 }
.search { margin-left: auto; width: 18rem; height: 2.25rem; padding: 0 .6rem; background: var(--soft); color: var(--dim); border: 1px solid var(--line); border-radius: .55rem; font-size: .87rem }
kbd, form button { margin-left: auto; font: .75rem/1.6 var(--mono); padding: 0 .4rem; border: 1px solid var(--line); border-radius: .3rem; background: var(--paper) }
.theme { padding: .55rem; color: var(--text) }
.theme svg:last-child, [data-theme="dark"] .theme svg:first-child { display: none }
[data-theme="dark"] .theme svg:last-child { display: block }
.layout, .page { display: grid; align-items: start; column-gap: var(--gap) }
.layout { grid-template-columns: clamp(12rem, 16vw, 15rem) minmax(0,1fr) }
.page { grid-template-columns: minmax(0,1fr) clamp(11.5rem, 16vw, 15rem) }
main:has(.page:target, .page :target) .page:not(:target,:has(:target)), .page + .page:not(:target,:has(:target)) { display: none }
.content { padding: 2.6rem 0 6rem }
nav { position: sticky; top: var(--bar); font-size: .89rem; color: var(--text) }
nav button { display: none }
.links { max-height: calc(100dvh - var(--bar)); overflow: auto; padding: 2.65rem 0; scrollbar-width: thin; scrollbar-color: transparent transparent; overscroll-behavior: contain }
.links:hover { scrollbar-color: var(--line) transparent }
nav a { display: flex; align-items: center; gap: .6rem; padding: .38rem .7rem }
.modules { border-right: 1px solid var(--line); min-height: calc(100dvh - var(--bar)) }
.modules .links { padding: 2rem 1.25rem 2rem 0 }
.modules h2 { font-size: .72rem; color: var(--dim); letter-spacing: .1em; text-transform: uppercase; margin: 1.7rem .7rem .65rem }
.modules a { border-radius: .45rem; font: .875rem/1.7 var(--mono) }
.modules a:first-child { font-family: inherit; font-weight: 550 }
.modules a svg { color: var(--dim); width: 1rem; height: 1rem }
.modules a.nested { padding-left: 2rem }
.modules a:hover, .results a:hover { background: var(--soft) }
.modules a[aria-current] { background: var(--tint); color: var(--accent) }
.modules a:is(:hover,[aria-current]) svg { color: currentColor }
.toc h2 { font-size: .9rem; letter-spacing: -.01em; color: var(--ink); margin-bottom: 1rem }
.toc a { padding: .36rem 0 .36rem 1rem; border-left: 1px solid var(--line); font-size: .86rem }
.toc a:not(.group) { font: .82rem/1.6 var(--mono); padding-left: 1.75rem }
.toc .group { font-weight: 550 }
.compact .symbol:not([aria-current]) + .members:not(:has([aria-current])) { display: none }
.toc a.member { color: var(--dim); padding-left: 2.5rem }
.toc a:is([aria-current],:hover) { color: var(--accent) }
.toc a[aria-current] { border-color: var(--accent); box-shadow: inset 1px 0 var(--accent); font-weight: 600 }
.intro { position: relative; isolation: isolate }
.intro:has(.orbit) { padding-right: 30% }
.orbit { position: absolute; z-index: -1; width: 32%; right: -1%; top: 50%; transform: translateY(-50%); color: var(--accent) }
.path { color: var(--accent); font: 550 .9rem/1.4 var(--mono) }
.path a:hover { text-decoration: underline }
.path svg { width: 1rem }
.content > section { padding-top: 2.25rem }
.content > section > h2 { padding-bottom: .95rem; border-bottom: 1px solid var(--line) }
small { font: 500 .8rem/1.6 var(--mono); color: var(--dim); background: var(--soft); padding: 0 .42rem; border: 1px solid var(--line); border-radius: .4rem; letter-spacing: 0 }
.row { position: relative; display: grid; align-items: center; grid-template-columns: auto 1fr auto; gap: 1rem; padding: 1.15rem .2rem; border-bottom: 1px solid var(--line) }
.tile { display: grid; place-items: center; background: var(--tint); color: var(--accent); width: 2.4rem; height: 2.4rem; border-radius: .65rem }
.tile svg { width: 1.3rem; height: 1.3rem }
.row > svg { color: var(--dim) }
.row strong { font: 600 1.03rem/1.45 var(--mono) }
.row .description { margin: .2rem 0 0; font-size: .94rem }
.row strong a::after { content: ""; position: absolute; inset: 0 }
.row .description a { position: relative }
.row:has(strong a):hover :is(strong,svg) { color: var(--accent) }
article, article section { padding: 1.6rem 0; border-bottom: 1px solid var(--line) }
article section { padding-bottom: 0; margin-top: 1.4rem; border: none; border-top: 1px dashed var(--line) }
.description { color: var(--text); margin: .75rem 0 0 }
.description a { color: var(--accent); text-decoration: underline; text-underline-offset: .2em }
.description img { max-width: 100% }
.description > :first-child { margin-top: 0 }
.description > :last-child { margin-bottom: 0 }
pre { white-space: pre-wrap; overflow-wrap: anywhere; padding: 1rem; border: 1px solid var(--line); border-radius: .65rem; margin: .8rem 0; background: var(--soft) }
code { font: .91rem/1.65 var(--mono) }
code a { color: var(--type); text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 42%, transparent); text-underline-offset: .2em }
code a:hover, code a:focus-visible { color: var(--accent); text-decoration-color: currentColor }
.intro .description h2 { font: 600 1.15rem/1.4 var(--mono); color: var(--ink); margin: 1.6rem 0 .5rem }
.intro .description h2:target { color: var(--accent) }
.intro .description h2 + p { margin-top: 0 }
code b { color: var(--type); font-weight: 500 }
code em { color: var(--accent); font-style: normal }
:not(pre) > code { color: var(--accent); background: var(--soft); padding: .1em .25em; border-radius: .25rem }
dl { display: grid; grid-template-columns: minmax(4rem,auto) 1fr; gap: .5rem 1rem }
dt, dd, dd .description { margin: 0 }
dialog { margin: 12vh auto 0; width: min(34rem,94vw); border: 1px solid var(--line); border-radius: 1rem; background: var(--paper); color: var(--text); padding: 0; box-shadow: 0 1.5rem 6rem #100c2526 }
dialog::backdrop { background: #100c2555 }
form { padding: 1rem; border-bottom: 1px solid var(--line) }
input { min-width: 0; flex: 1; outline: none !important }
.results { padding: .75rem; max-height: 52dvh; overflow: auto; font: .9rem/1.5 var(--mono) }
.results a { display: block; padding: .6rem; border-radius: .4rem }

@media(max-width: 65rem) {
  :root { --top: calc(var(--bar) + 3rem) }
  .layout, .page { display: block }
  .content { padding-top: 2rem }
  nav { position: fixed; z-index: 2; top: var(--bar); background: var(--paper); border-bottom: 1px solid var(--line); width: 50% }
  .modules { min-height: 0; left: 0; border-right: 0 }
  .toc { right: 0 }
  nav button { display: flex; padding: 0 4vw; width: 100%; height: 3rem; font-weight: 550 }
  .toc button { justify-content: flex-end }
  .toc h2, [aria-expanded="false"] + .links { display: none }
  nav:has([aria-expanded="true"]) { z-index: 3 }
  .links, .modules .links { position: fixed; top: var(--top); left: 0; width: 100%; padding: 1rem 4vw; max-height: 65dvh; background: var(--paper); box-shadow: 0 1rem 1.5rem #100c251a }
  main { padding-top: 3rem; max-width: 48rem; margin: auto }
  .bar, .layout { padding-inline: 4vw }
}
@media(max-width: 40rem) {
  .search { width: auto; padding: .5rem; background: none; border: 0 }
  .search span, kbd, .orbit { display: none }
  .intro:has(.orbit) { padding-right: 0 }
  .label { font-size: .84rem; margin: 0; padding-left: .6rem }
  .row { gap: .7rem; align-items: start }
  .row > svg { margin-top: .3rem }
  .row .description { font-size: .9rem }
  .tile { width: 2rem; height: 2rem }
}
`;
