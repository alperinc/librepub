/**
 * LibrePub's default book stylesheet. Deliberately conservative: it relies on
 * properties every reading system supports, uses relative units so the
 * reader's own font size and margins win, and never sets colours or fonts the
 * user cannot override.
 */
export const DEFAULT_BOOK_CSS = `@charset "UTF-8";
/* LibrePub default book styles */
html, body { margin: 0; padding: 0; }
body { line-height: 1.45; widows: 2; orphans: 2; }
p { margin: 0; text-indent: 1.3em; text-align: justify; -webkit-hyphens: auto; hyphens: auto; }
h1 + p, h2 + p, h3 + p, h4 + p, h5 + p, h6 + p, hr + p, figure + p, blockquote + p, p.noindent, .center, .right { text-indent: 0; }
p.center { text-align: center; }
p.right { text-align: right; }
h1, h2, h3, h4, h5, h6 { text-align: center; line-height: 1.2; font-weight: bold; page-break-after: avoid; break-after: avoid; -webkit-hyphens: manual; hyphens: manual; }
h1 { font-size: 1.6em; margin: 2.5em 0 1.5em; page-break-before: always; break-before: page; }
h2 { font-size: 1.3em; margin: 2em 0 1em; }
h3 { font-size: 1.15em; margin: 1.5em 0 0.8em; }
h4, h5, h6 { font-size: 1em; margin: 1.2em 0 0.6em; }
blockquote { margin: 1em 1.5em; }
blockquote p { text-indent: 0; margin: 0.4em 0; }
.epigraph { margin: 1.5em 2em 2em; font-style: italic; }
.dedication { margin: 3em 2em; text-align: center; font-style: italic; }
.poem p { text-indent: 0; text-align: left; margin-left: 1.5em; }
hr.scene-break { border: 0; margin: 1.2em auto; text-align: center; height: 1em; }
hr.scene-break::after { content: "\\2042"; }
figure { margin: 1em 0; text-align: center; page-break-inside: avoid; break-inside: avoid; }
figure img, p img { max-width: 100%; height: auto; }
figcaption { font-size: 0.9em; margin-top: 0.4em; text-indent: 0; }
ul, ol { margin: 0.8em 0 0.8em 1.5em; padding: 0; }
li p { text-indent: 0; }
pre { white-space: pre-wrap; font-size: 0.85em; margin: 1em 0; }
code { font-size: 0.9em; }
table { border-collapse: collapse; margin: 1em auto; }
th, td { border: 1px solid; padding: 0.2em 0.5em; text-align: left; vertical-align: top; }
.smallcaps { font-variant: small-caps; }
.underline { text-decoration: underline; }
sup, sub { line-height: 0; font-size: 0.75em; }
sup.noteref a { text-decoration: none; }
section.notes { margin-top: 2.5em; border-top: 1px solid; padding-top: 0.8em; font-size: 0.9em; }
section.notes h2.notes-heading { font-size: 1em; text-align: left; margin: 0 0 0.5em; }
section.notes aside { margin: 0 0 0.6em; }
aside p { text-indent: 0; }
.note-label { font-weight: bold; margin-bottom: 0.2em; }
.cover { margin: 0; padding: 0; text-align: center; }
.cover svg, .cover img { height: 100%; max-width: 100%; }
nav ol { list-style-type: none; }
`;

export const COVER_CSS = `@page { margin: 0; }
html, body { margin: 0; padding: 0; height: 100%; text-align: center; }
svg { display: block; width: 100%; height: 100%; }
img { max-width: 100%; max-height: 100%; }
`;
