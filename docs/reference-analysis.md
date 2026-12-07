# Reference analysis (clean-room record)

LibrePub studied two open-source projects to understand which problems users
have and how others approach them. **No source code, CSS, markup, text or assets
were copied.** This note records only functional observations, which were then
turned into LibrePub's own requirements and designs.

## 1. ePubLift (`epublift-main`) — AGPL-3.0-or-later

Rust CLI + web service + desktop GUI.

Observed capabilities:
- Validation with epubcheck-compatible message IDs via a Rust engine compiled
  to WebAssembly for in-browser use; human and JSON output; exit codes that
  separate "invalid book" from "unreadable input".
- Repair of "certain-to-be-right" defects: undeclared HTML entities, invalid ids
  and their links, duplicate/dangling spine and manifest entries, empty
  metadata, wrong package versions, fonts pointing at missing files, content
  needing wrapping; re-validation after repair; original never modified.
- Upgrade of EPUB 2 to EPUB 3.3; optional WebP re-encoding (off by default,
  because Kobo e-ink readers display WebP as blank pages).
- KEPUB conversion for Kobo; metadata editing; archival compression.
- PDF import with three tiers (born-digital text layer / embedded OCR layer /
  pure scan → OCR), header/footer stripping, de-hyphenation, heading detection
  by font size, outline-based chapters, figure extraction, image down-scaling.
- Device-compatibility notes (verified vs. vendor-reported image support).

Licence consequence: AGPL. LibrePub must not reuse its code. Behaviour above is
general domain knowledge (EPUB specification rules, reader quirks) and was
re-specified independently.

## 2. PDF to EPUB & AZW3 Studio (`pdftoepub--main`) — MIT

Python + FastAPI local studio.

Observed capabilities:
- Per-page PDF classification: blank, scanned (few characters), corrupted text
  layer (replacement characters, implausible mixed-case tokens), clean digital.
- OCR with Tesseract (Turkish model) and EasyOCR fallback (GPU).
- Turkish-specific cleaning: dialogue-quote misreads, de-hyphenation with
  compound preservation, tracked-font word splits, header/footer/page-number
  removal, garbage-line filtering, paragraph reconstruction, footnote extraction.
- Selective LLM "in-painting" of high-anomaly paragraphs with length-ratio
  guardrails.
- AZW3 via Calibre's `ebook-convert`.

Licence consequence: the project itself is MIT, but it depends on **PyMuPDF**
and **ebooklib**, both AGPL. LibrePub avoids both.

Design lesson: its AI step asks the model to *complete missing words* and
applies the result automatically when the length ratio looks plausible. LibrePub
treats any word not present in the source as **unverified** and never applies
AI output without per-change user approval.

## 3. Where LibrePub goes further

| Area | References | LibrePub |
|---|---|---|
| Processing location | CLI/desktop or upload | Browser-first engine, server only for heavy jobs, location always shown |
| Validation | epubcheck IDs | Own codes, 4 severities, accessibility/security/compatibility categories, every finding linked to a repair |
| Repair | safe fixes | Safe + risky (approval), multi-pass, before/after report |
| Formats | EPUB, KEPUB, PDF/MD import, AZW3 via Calibre | + TXT, HTML, DOCX, MOBI/AZW3 import, EPUB→PDF/TXT/MD/HTML |
| Text restoration | Turkish rules | Rule engine with language profiles, change records, review UI |
| AI | auto-applied in-painting | Off by default, consent, diff, per-change accept/reject, unverified-word flags |
| Editing / reading | — | Browser editor (WYSIWYG + source + CSS), sandboxed reader |
| Licence | AGPL / MIT with AGPL deps | MIT with permissive dependencies only |
