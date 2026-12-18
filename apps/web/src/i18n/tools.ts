/**
 * The tool catalogue: one indexable page per tool, each with a working island
 * and its own explanatory text in English and Turkish.
 */
import type { Locale, UiKey } from './ui';

export type IslandKind = 'tool' | 'restore' | 'reader' | 'editor' | 'metadata' | 'batch';
export type ToolOp = 'convert' | 'validate' | 'repair' | 'optimize';

export interface ToolConfig {
  op: ToolOp;
  /** Formats the tool accepts (detected by content). Empty = anything convertible. */
  accept: string[];
  /** Fixed target for conversions; omitted = user chooses. */
  target?: string;
  /** OCR switched on by default. */
  ocr?: boolean;
}

export interface ToolText {
  title: string;
  description: string;
  h1: string;
  lead: string;
  steps: string[];
  faq: { q: string; a: string }[];
}

export interface Tool {
  slug: string;
  nav: UiKey;
  island: IslandKind;
  config?: ToolConfig;
  related: string[];
  text: Record<Locale, ToolText>;
}

export const TOOLS: Tool[] = [
  {
    slug: 'convert',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: [] },
    related: ['pdf-to-epub', 'epub-to-kepub', 'epub-to-azw3', 'epub-to-pdf'],
    text: {
      en: {
        title: 'E-book converter — EPUB, PDF, AZW3, KEPUB, DOCX, Markdown | LibrePub',
        description: 'Convert e-books between EPUB, KEPUB, AZW3, MOBI, PDF, DOCX, HTML, Markdown and plain text, in your browser. Chapters, footnotes, images and metadata are kept.',
        h1: 'E-book converter',
        lead: 'Turn any supported book into the format your reader, printer or editor needs. LibrePub reads the file by its content, rebuilds the structure — chapters, headings, footnotes, images, table of contents — and writes a new file. Your original stays untouched.',
        steps: [
          'Drop a file. The format is detected from its content, not its name.',
          'Pick the target format. Only conversions LibrePub can really perform are offered.',
          'Start. Most conversions run in your browser; you can see where the work happens.',
          'Download the result and check it in the reader or the validator.',
        ],
        faq: [
          { q: 'Which conversions are supported?', a: 'From EPUB, KEPUB, PDF, MOBI, AZW3, DOCX, HTML, Markdown and TXT to EPUB 3, KEPUB, AZW3, MOBI, PDF, DOCX, single-file HTML, Markdown and TXT.' },
          { q: 'Is anything lost?', a: 'Plain text and Markdown cannot carry images or styling, and PDF input depends on how the PDF was made. The report lists every warning for your file.' },
          { q: 'Can I convert DRM-protected books?', a: 'No. LibrePub detects DRM and stops. It does not remove copy protection.' },
        ],
      },
      tr: {
        title: 'E-kitap dönüştürücü — EPUB, PDF, AZW3, KEPUB, DOCX, Markdown | LibrePub',
        description: 'E-kitapları EPUB, KEPUB, AZW3, MOBI, PDF, DOCX, HTML, Markdown ve düz metin arasında tarayıcınızda dönüştürün. Bölümler, dipnotlar, görseller ve metadata korunur.',
        h1: 'E-kitap dönüştürücü',
        lead: 'Desteklenen her kitabı okuyucunuzun, yazıcınızın veya editörünüzün ihtiyaç duyduğu formata çevirin. LibrePub dosyayı içeriğine göre okur; bölümleri, başlıkları, dipnotları, görselleri ve içindekiler tablosunu yeniden kurar ve yeni bir dosya yazar. Orijinal dosyanıza dokunulmaz.',
        steps: [
          'Bir dosya bırakın. Format, adına göre değil içeriğine göre algılanır.',
          'Hedef formatı seçin. Yalnızca LibrePub’ın gerçekten yapabildiği dönüşümler sunulur.',
          'Başlatın. Dönüşümlerin çoğu tarayıcınızda çalışır; işin nerede yapıldığını görürsünüz.',
          'Sonucu indirin ve okuyucuda ya da doğrulayıcıda kontrol edin.',
        ],
        faq: [
          { q: 'Hangi dönüşümler destekleniyor?', a: 'EPUB, KEPUB, PDF, MOBI, AZW3, DOCX, HTML, Markdown ve TXT’den EPUB 3, KEPUB, AZW3, MOBI, PDF, DOCX, tek dosya HTML, Markdown ve TXT’ye.' },
          { q: 'Bir şey kaybolur mu?', a: 'Düz metin ve Markdown görsel ya da stil taşıyamaz; PDF girdisinin sonucu da PDF’in nasıl üretildiğine bağlıdır. Rapor, dosyanız için her uyarıyı listeler.' },
          { q: 'DRM korumalı kitapları dönüştürebilir miyim?', a: 'Hayır. LibrePub DRM’i tespit eder ve durur. Kopya korumasını kaldırmaz.' },
        ],
      },
    },
  },
  {
    slug: 'pdf-to-epub',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: ['pdf'], target: 'epub' },
    related: ['ocr-to-epub', 'text-restoration', 'epub-validator', 'epub-reader'],
    text: {
      en: {
        title: 'PDF to EPUB converter — reflowable e-books from PDF | LibrePub',
        description: 'Convert PDF to a reflowable EPUB 3 in your browser. LibrePub analyses every page, detects columns, headers, footers and footnotes, and only runs OCR where a page has no usable text.',
        h1: 'PDF to EPUB',
        lead: 'A PDF fixes text to the page; an EPUB lets it flow to any screen. LibrePub analyses each page — digital text or scan, columns, running headers and page numbers, headings by font size — and rebuilds the book as real chapters and paragraphs. Clean digital pages are read directly; OCR is only used where a page needs it.',
        steps: [
          'Drop the PDF. LibrePub checks whether its pages contain real text or scans.',
          'Choose the language and whether to clean up recognition and encoding errors.',
          'Start the conversion. Digital PDFs are converted in your browser.',
          'Download the EPUB, then open it in the reader to check the result.',
        ],
        faq: [
          { q: 'My PDF is a scan. Will it work?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "For selectable text, enable OCR. Leave it off to preserve scanned pages as images." : 'Scanned pages need OCR. Use the OCR to EPUB tool, which runs Tesseract on the LibrePub server for the pages that need it.' },
          { q: 'Are headers and page numbers removed?', a: 'Lines that repeat at the top or bottom of many pages are recognised as running headers and footers and left out of the text.' },
          { q: 'What about password-protected PDFs?', a: 'LibrePub asks for the password. It does not bypass protection that forbids copying text.' },
        ],
      },
      tr: {
        title: 'PDF’den EPUB’a dönüştürücü — PDF’den akışkan e-kitap | LibrePub',
        description: 'PDF’i tarayıcınızda akışkan bir EPUB 3’e dönüştürün. LibrePub her sayfayı analiz eder; sütunları, üst ve alt bilgileri, dipnotları algılar ve OCR’ı yalnızca kullanılabilir metni olmayan sayfalarda çalıştırır.',
        h1: 'PDF’den EPUB’a',
        lead: 'PDF metni sayfaya sabitler; EPUB ise her ekrana akmasını sağlar. LibrePub her sayfayı analiz eder — dijital metin mi tarama mı, sütunlar, tekrarlanan üst bilgiler ve sayfa numaraları, yazı boyutuna göre başlıklar — ve kitabı gerçek bölümler ve paragraflar olarak yeniden kurar. Temiz dijital sayfalar doğrudan okunur; OCR yalnızca gereken sayfada kullanılır.',
        steps: [
          'PDF’i bırakın. LibrePub sayfalarda gerçek metin mi yoksa tarama mı olduğunu kontrol eder.',
          'Dili ve tanıma/kodlama hatalarının temizlenip temizlenmeyeceğini seçin.',
          'Dönüşümü başlatın. Dijital PDF’ler tarayıcınızda dönüştürülür.',
          'EPUB’ı indirin, ardından sonucu kontrol etmek için okuyucuda açın.',
        ],
        faq: [
          { q: 'PDF’im taranmış. İşe yarar mı?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Seçilebilir metin için OCR’ı açın. Taranmış sayfaları görsel olarak korumak için kapalı bırakın." : 'Taranmış sayfalar OCR gerektirir. Gereken sayfalarda LibrePub sunucusunda Tesseract çalıştıran OCR’dan EPUB’a aracını kullanın.' },
          { q: 'Üst bilgiler ve sayfa numaraları kaldırılır mı?', a: 'Birçok sayfanın üstünde veya altında tekrarlanan satırlar üst/alt bilgi olarak tanınır ve metne alınmaz.' },
          { q: 'Parola korumalı PDF’ler ne olacak?', a: 'LibrePub parolayı sorar. Metin kopyalamayı yasaklayan korumayı aşmaz.' },
        ],
      },
    },
  },
  {
    slug: 'ocr-to-epub',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: ['pdf'], target: 'epub', ocr: true },
    related: ['pdf-to-epub', 'text-restoration', 'epub-editor'],
    text: {
      en: {
        title: 'OCR to EPUB — turn scanned books into e-books | LibrePub',
        description: 'Digitise scanned PDF books into EPUB with OCR. Turkish and English recognition with Tesseract, image preprocessing, confidence scores and low-confidence flags.',
        h1: 'OCR to EPUB',
        lead: 'For scanned books, the text has to be recognised first. LibrePub renders each scanned page, cleans the image — contrast, noise, skew, margins — and runs Tesseract with the right language model. Pages that already contain digital text are read directly. Low-confidence pages are flagged in the report so you know where to look.',
        steps: [
          'Drop the scanned PDF and choose the book’s language.',
          import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Your browser loads the language model and reads scanned pages on your device." : 'The file is uploaded to the LibrePub server, where OCR runs in an isolated job.',
          'Follow the progress page by page; you can cancel at any time.',
          'Download the EPUB. Run text restoration to fix remaining recognition errors.',
        ],
        faq: [
          { q: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Where does OCR run?" : 'Why does OCR run on the server?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "OCR runs in your browser. Processing time depends on the number of pages and your device." : 'Recognising a whole book takes a lot of memory and time. The server runs it in an isolated worker with a time limit and deletes your file afterwards.' },
          { q: 'How accurate is it?', a: 'It depends on scan quality. The report gives a confidence score per page and lists pages below the threshold.' },
          { q: 'Which languages?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "English, Turkish or both together." : 'Any language the server has a Tesseract model for. Turkish is a priority, including the dotted and dotless i.' },
        ],
      },
      tr: {
        title: 'OCR’dan EPUB’a — taranmış kitapları e-kitaba dönüştürün | LibrePub',
        description: 'Taranmış PDF kitapları OCR ile EPUB’a dijitalleştirin. Tesseract ile Türkçe ve İngilizce tanıma, görsel ön işleme, güven puanları ve düşük güven işaretleri.',
        h1: 'OCR’dan EPUB’a',
        lead: 'Taranmış kitaplarda önce metnin tanınması gerekir. LibrePub her taranmış sayfayı işler, görüntüyü temizler — kontrast, gürültü, eğiklik, kenar boşlukları — ve Tesseract’ı doğru dil modeliyle çalıştırır. Zaten dijital metin içeren sayfalar doğrudan okunur. Düşük güvenli sayfalar raporda işaretlenir; nereye bakmanız gerektiğini bilirsiniz.',
        steps: [
          'Taranmış PDF’i bırakın ve kitabın dilini seçin.',
          import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Tarayıcınız dil modelini indirir ve sayfaları cihazınızda okur." : 'Dosya LibrePub sunucusuna yüklenir; OCR yalıtılmış bir işte çalışır.',
          'İlerlemeyi sayfa sayfa izleyin; istediğiniz an iptal edebilirsiniz.',
          'EPUB’ı indirin. Kalan tanıma hatalarını düzeltmek için metin restorasyonunu çalıştırın.',
        ],
        faq: [
          { q: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "OCR nerede çalışıyor?" : 'OCR neden sunucuda çalışıyor?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "OCR tarayıcınızda çalışır. İşlem süresi sayfa sayısına ve cihazınıza bağlıdır." : 'Bütün bir kitabı tanımak çok bellek ve zaman ister. Sunucu bunu süre sınırı olan yalıtılmış bir worker’da çalıştırır ve ardından dosyanızı siler.' },
          { q: 'Ne kadar doğru?', a: 'Tarama kalitesine bağlıdır. Rapor her sayfa için bir güven puanı verir ve eşiğin altındaki sayfaları listeler.' },
          { q: 'Hangi diller?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Türkçe, İngilizce veya ikisi birlikte." : 'Sunucuda Tesseract modeli bulunan her dil. Noktalı ve noktasız i dahil Türkçe önceliklidir.' },
        ],
      },
    },
  },
  {
    slug: 'epub-to-pdf',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: ['epub', 'kepub'], target: 'pdf' },
    related: ['convert', 'epub-reader', 'epub-validator'],
    text: {
      en: {
        title: 'EPUB to PDF — typeset e-books for print | LibrePub',
        description: 'Convert EPUB to a print-ready PDF with real typesetting: justified text, hyphenation, running heads, page numbers, a table of contents and embedded fonts.',
        h1: 'EPUB to PDF',
        lead: 'LibrePub typesets the book instead of printing web pages: justified paragraphs with hyphenation, a title page, a table of contents with page numbers, running heads and embedded Literata fonts that cover Turkish and most Latin languages. Choose a page size from A4 to pocket formats.',
        steps: [
          'Drop the EPUB.',
          'Choose the page size.',
          'Start. Typesetting runs in your browser.',
          'Download the PDF.',
        ],
        faq: [
          { q: 'Are images included?', a: 'Yes, JPEG and PNG images are placed and scaled to the text block.' },
          { q: 'Will the book look like the EPUB?', a: 'The PDF follows the book’s structure — headings, emphasis, lists, footnotes — with LibrePub’s own book typography rather than the EPUB’s CSS.' },
          { q: 'Which fonts are used?', a: 'Literata, an open font (SIL OFL) designed for long reading, embedded and subset in the PDF.' },
        ],
      },
      tr: {
        title: 'EPUB’dan PDF’e — e-kitapları baskı için dizin | LibrePub',
        description: 'EPUB’ı gerçek dizgiyle baskıya hazır PDF’e dönüştürün: iki yana yaslı metin, heceleme, sayfa başlıkları, sayfa numaraları, içindekiler ve gömülü fontlar.',
        h1: 'EPUB’dan PDF’e',
        lead: 'LibrePub web sayfası yazdırmak yerine kitabı dizer: hecelemeli iki yana yaslı paragraflar, iç kapak, sayfa numaralı içindekiler, sayfa başlıkları ve Türkçeyi ve Latin alfabeli dillerin çoğunu kapsayan gömülü Literata fontları. A4’ten cep boyuna kadar sayfa boyutunu seçin.',
        steps: [
          'EPUB’ı bırakın.',
          'Sayfa boyutunu seçin.',
          'Başlatın. Dizgi tarayıcınızda çalışır.',
          'PDF’i indirin.',
        ],
        faq: [
          { q: 'Görseller dahil mi?', a: 'Evet, JPEG ve PNG görseller metin alanına göre yerleştirilir ve ölçeklenir.' },
          { q: 'Kitap EPUB’daki gibi mi görünecek?', a: 'PDF, kitabın yapısını — başlıklar, vurgular, listeler, dipnotlar — EPUB’ın CSS’i yerine LibrePub’ın kendi kitap tipografisiyle izler.' },
          { q: 'Hangi fontlar kullanılıyor?', a: 'Uzun okuma için tasarlanmış açık bir font (SIL OFL) olan Literata; PDF’e alt küme olarak gömülür.' },
        ],
      },
    },
  },
  {
    slug: 'epub-to-kepub',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: ['epub'], target: 'kepub' },
    related: ['epub-optimizer', 'epub-to-azw3', 'epub-validator'],
    text: {
      en: {
        title: 'EPUB to KEPUB converter for Kobo e-readers | LibrePub',
        description: 'Convert EPUB to Kobo KEPUB in your browser for faster page turns, reading statistics and better footnotes on Kobo devices. Nothing is uploaded.',
        h1: 'EPUB to KEPUB',
        lead: 'Kobo devices open plain EPUBs with an older engine. As KEPUB, the same book gets Kobo’s modern renderer: faster page turns, reading statistics, time-left estimates and pop-up footnotes. LibrePub adds Kobo’s sentence spans and wrapper elements, keeps your styling and names the file .kepub.epub so the device recognises it.',
        steps: [
          'Drop the EPUB.',
          'Start — conversion runs in your browser in seconds.',
          'Download the .kepub.epub file.',
          'Copy it to your Kobo over USB or sync it with your library.',
        ],
        faq: [
          { q: 'Does KEPUB work on other readers?', a: 'A KEPUB is still a valid EPUB, so other readers open it, but the extra markup only helps on Kobo.' },
          { q: 'Should I optimise first?', a: 'For large books, run the optimizer with the Kobo profile first; it reduces size without changing the text.' },
          { q: 'Can I turn a KEPUB back into EPUB?', a: 'Yes, use the converter with a KEPUB file; the Kobo markup is removed.' },
        ],
      },
      tr: {
        title: 'Kobo e-okuyucular için EPUB’dan KEPUB’a dönüştürücü | LibrePub',
        description: 'Kobo cihazlarda daha hızlı sayfa çevirme, okuma istatistikleri ve daha iyi dipnotlar için EPUB’ı tarayıcınızda Kobo KEPUB’a dönüştürün. Hiçbir şey yüklenmez.',
        h1: 'EPUB’dan KEPUB’a',
        lead: 'Kobo cihazlar düz EPUB’ları eski bir motorla açar. KEPUB olarak aynı kitap Kobo’nun modern işleyicisini kullanır: daha hızlı sayfa çevirme, okuma istatistikleri, kalan süre tahmini ve açılır dipnotlar. LibrePub Kobo’nun cümle span’lerini ve sarmalayıcı öğelerini ekler, stilinizi korur ve cihazın tanıması için dosyayı .kepub.epub olarak adlandırır.',
        steps: [
          'EPUB’ı bırakın.',
          'Başlatın — dönüşüm tarayıcınızda saniyeler içinde biter.',
          '.kepub.epub dosyasını indirin.',
          'USB ile Kobo’nuza kopyalayın veya kitaplığınızla eşitleyin.',
        ],
        faq: [
          { q: 'KEPUB başka okuyucularda çalışır mı?', a: 'KEPUB yine geçerli bir EPUB’dır; diğer okuyucular açar, ancak ek işaretlemeler yalnızca Kobo’da işe yarar.' },
          { q: 'Önce optimize etmeli miyim?', a: 'Büyük kitaplarda önce optimize ediciyi Kobo profiliyle çalıştırın; metni değiştirmeden boyutu küçültür.' },
          { q: 'KEPUB’ı yeniden EPUB’a çevirebilir miyim?', a: 'Evet, dönüştürücüyü KEPUB dosyasıyla kullanın; Kobo işaretlemeleri kaldırılır.' },
        ],
      },
    },
  },
  {
    slug: 'epub-to-azw3',
    nav: 'nav.convert',
    island: 'tool',
    config: { op: 'convert', accept: ['epub', 'kepub'], target: 'azw3' },
    related: ['epub-to-kepub', 'epub-optimizer', 'convert'],
    text: {
      en: {
        title: 'EPUB to AZW3 converter for Kindle | LibrePub',
        description: 'Convert EPUB to Kindle AZW3 (KF8) in your browser, with the table of contents, images, cover and metadata preserved. No upload, no account.',
        h1: 'EPUB to AZW3',
        lead: 'AZW3, also called KF8, is the Kindle format that keeps modern layout: CSS, embedded fonts, images and a navigable table of contents. LibrePub writes AZW3 itself, without external tools, so the conversion runs on your device. For very old Kindles you can also choose MOBI in the general converter.',
        steps: [
          'Drop the EPUB.',
          'Start the conversion in your browser.',
          'Download the .azw3 file.',
          'Copy it to the Kindle’s documents folder over USB.',
        ],
        faq: [
          { q: 'Does it work with Send to Kindle?', a: 'Amazon’s Send to Kindle service accepts EPUB directly; AZW3 is for copying over USB and for other Kindle-compatible apps.' },
          { q: 'Is my DRM-protected Kindle book supported?', a: 'No. LibrePub does not remove DRM.' },
          { q: 'Has it been tested on devices?', a: 'The files are checked by reading them back with LibrePub’s own MOBI/AZW3 reader. Testing on physical Kindles is listed as an open item in the project’s progress notes.' },
        ],
      },
      tr: {
        title: 'Kindle için EPUB’dan AZW3’e dönüştürücü | LibrePub',
        description: 'EPUB’ı tarayıcınızda Kindle AZW3 (KF8) formatına dönüştürün; içindekiler, görseller, kapak ve metadata korunur. Yükleme yok, hesap yok.',
        h1: 'EPUB’dan AZW3’e',
        lead: 'KF8 olarak da bilinen AZW3, modern düzeni koruyan Kindle formatıdır: CSS, gömülü fontlar, görseller ve gezinilebilir içindekiler. LibrePub AZW3’ü harici araç olmadan kendisi yazar; dönüşüm cihazınızda çalışır. Çok eski Kindle’lar için genel dönüştürücüde MOBI’yi de seçebilirsiniz.',
        steps: [
          'EPUB’ı bırakın.',
          'Dönüşümü tarayıcınızda başlatın.',
          '.azw3 dosyasını indirin.',
          'USB ile Kindle’ın documents klasörüne kopyalayın.',
        ],
        faq: [
          { q: 'Send to Kindle ile çalışır mı?', a: 'Amazon’un Send to Kindle servisi EPUB’ı doğrudan kabul eder; AZW3 USB ile kopyalamak ve diğer Kindle uyumlu uygulamalar içindir.' },
          { q: 'DRM korumalı Kindle kitabım destekleniyor mu?', a: 'Hayır. LibrePub DRM kaldırmaz.' },
          { q: 'Cihazlarda test edildi mi?', a: 'Dosyalar LibrePub’ın kendi MOBI/AZW3 okuyucusuyla geri okunarak kontrol edilir. Fiziksel Kindle’larda test, projenin ilerleme notlarında açık bir madde olarak yer alıyor.' },
        ],
      },
    },
  },
  {
    slug: 'epub-validator',
    nav: 'nav.validate',
    island: 'tool',
    config: { op: 'validate', accept: ['epub', 'kepub'] },
    related: ['epub-repair', 'epub-optimizer', 'epub-editor'],
    text: {
      en: {
        title: 'EPUB validator — check EPUB 2 and EPUB 3 files online | LibrePub',
        description: 'Validate EPUB 2 and EPUB 3.3 files in your browser: container, OPF, spine, navigation, NCX, XHTML, CSS, links, images, metadata and accessibility, with fixable problems marked.',
        h1: 'EPUB validator',
        lead: 'Find out why a book is rejected by a store or misbehaves on a reader. The validator checks the ZIP container and mimetype, the package document, manifest and spine, navigation and NCX, every XHTML and CSS file, links and image references, character encodings, metadata and basic accessibility. Each finding has a severity — critical, error, warning or information — and those LibrePub can fix are marked.',
        steps: [
          'Drop an EPUB. It is checked in your browser and never uploaded.',
          'Read the findings, grouped by severity, with file and line.',
          'Repair the fixable problems in one step, or edit the book yourself.',
        ],
        faq: [
          { q: 'Is this the same as EPUBCheck?', a: 'No. It is LibrePub’s own validator, written from the EPUB specifications. For store submission, also run the official W3C EPUBCheck.' },
          { q: 'What does a critical finding mean?', a: 'The book cannot be opened reliably, for example because the package document is missing or the ZIP is damaged.' },
          { q: 'Is my book uploaded?', a: 'No. Validation runs entirely in your browser.' },
        ],
      },
      tr: {
        title: 'EPUB doğrulayıcı — EPUB 2 ve EPUB 3 dosyalarını çevrimiçi denetleyin | LibrePub',
        description: 'EPUB 2 ve EPUB 3.3 dosyalarını tarayıcınızda doğrulayın: container, OPF, spine, navigasyon, NCX, XHTML, CSS, bağlantılar, görseller, metadata ve erişilebilirlik; onarılabilir sorunlar işaretlenir.',
        h1: 'EPUB doğrulayıcı',
        lead: 'Bir kitabın neden bir mağaza tarafından reddedildiğini ya da bir okuyucuda neden sorun çıkardığını öğrenin. Doğrulayıcı ZIP container’ı ve mimetype’ı, paket belgesini, manifest ve spine’ı, navigasyonu ve NCX’i, her XHTML ve CSS dosyasını, bağlantıları ve görsel başvurularını, karakter kodlamalarını, metadata’yı ve temel erişilebilirliği denetler. Her bulgunun bir önem derecesi vardır — kritik, hata, uyarı veya bilgi — ve LibrePub’ın onarabildikleri işaretlenir.',
        steps: [
          'Bir EPUB bırakın. Tarayıcınızda denetlenir ve asla yüklenmez.',
          'Önem derecesine göre gruplanmış bulguları dosya ve satır bilgisiyle okuyun.',
          'Onarılabilir sorunları tek adımda onarın ya da kitabı kendiniz düzenleyin.',
        ],
        faq: [
          { q: 'Bu EPUBCheck ile aynı mı?', a: 'Hayır. EPUB spesifikasyonlarından yazılmış, LibrePub’ın kendi doğrulayıcısıdır. Mağazaya göndermeden önce resmî W3C EPUBCheck’i de çalıştırın.' },
          { q: 'Kritik bulgu ne anlama gelir?', a: 'Kitap güvenilir şekilde açılamaz; örneğin paket belgesi eksiktir veya ZIP hasarlıdır.' },
          { q: 'Kitabım yükleniyor mu?', a: 'Hayır. Doğrulama tamamen tarayıcınızda çalışır.' },
        ],
      },
    },
  },
  {
    slug: 'epub-repair',
    nav: 'nav.repair',
    island: 'tool',
    config: { op: 'repair', accept: ['epub', 'kepub'] },
    related: ['epub-validator', 'epub-optimizer', 'epub-editor'],
    text: {
      en: {
        title: 'EPUB repair — fix broken EPUB files and upgrade to EPUB 3 | LibrePub',
        description: 'Repair broken EPUBs in your browser: mimetype, container, manifest, spine, navigation, XHTML and metadata errors. Safe fixes are automatic; risky ones wait for your approval.',
        h1: 'EPUB repair',
        lead: 'LibrePub repairs what the validator finds: a misplaced mimetype, missing manifest entries, broken spine references, malformed XHTML, missing navigation, invalid dates and language tags, and more. Safe repairs are applied automatically. Repairs that could change how the book looks or reads are listed separately and only applied if you approve them. You can also upgrade an EPUB 2 book to EPUB 3 in the same step.',
        steps: [
          'Drop the EPUB.',
          'Review the riskier repairs and tick the ones you want.',
          'Start. Repairs run in your browser and the book is validated again.',
          'Download the repaired copy and compare the before and after counts.',
        ],
        faq: [
          { q: 'Is my original file changed?', a: 'Never. The repaired book is a new file.' },
          { q: 'What makes a repair “risky”?', a: 'It removes or rewrites content, for example dropping an unreadable file or rebuilding the table of contents from headings.' },
          { q: 'What does upgrading to EPUB 3 do?', a: 'It adds a navigation document, modern metadata and landmarks, while keeping the NCX for older readers.' },
        ],
      },
      tr: {
        title: 'EPUB onarma — bozuk EPUB dosyalarını düzeltin ve EPUB 3’e yükseltin | LibrePub',
        description: 'Bozuk EPUB’ları tarayıcınızda onarın: mimetype, container, manifest, spine, navigasyon, XHTML ve metadata hataları. Güvenli düzeltmeler otomatiktir; riskli olanlar onayınızı bekler.',
        h1: 'EPUB onarma',
        lead: 'LibrePub doğrulayıcının bulduklarını onarır: yanlış yerdeki mimetype, eksik manifest girdileri, bozuk spine başvuruları, hatalı XHTML, eksik navigasyon, geçersiz tarihler ve dil etiketleri ve daha fazlası. Güvenli onarımlar otomatik uygulanır. Kitabın görünümünü veya okunuşunu değiştirebilecek onarımlar ayrıca listelenir ve yalnızca onaylarsanız uygulanır. Aynı adımda bir EPUB 2 kitabını EPUB 3’e de yükseltebilirsiniz.',
        steps: [
          'EPUB’ı bırakın.',
          'Daha riskli onarımları inceleyin ve istediklerinizi işaretleyin.',
          'Başlatın. Onarımlar tarayıcınızda çalışır ve kitap yeniden doğrulanır.',
          'Onarılmış kopyayı indirin ve önceki/sonraki sayıları karşılaştırın.',
        ],
        faq: [
          { q: 'Orijinal dosyam değişir mi?', a: 'Asla. Onarılmış kitap yeni bir dosyadır.' },
          { q: 'Bir onarımı “riskli” yapan nedir?', a: 'İçeriği kaldırması veya yeniden yazmasıdır; örneğin okunamayan bir dosyayı çıkarmak ya da içindekileri başlıklardan yeniden oluşturmak.' },
          { q: 'EPUB 3’e yükseltmek ne yapar?', a: 'Eski okuyucular için NCX’i korurken bir navigasyon belgesi, modern metadata ve yer işaretleri ekler.' },
        ],
      },
    },
  },
  {
    slug: 'epub-optimizer',
    nav: 'nav.optimize',
    island: 'tool',
    config: { op: 'optimize', accept: ['epub', 'kepub'] },
    related: ['epub-to-kepub', 'epub-to-azw3', 'epub-validator'],
    text: {
      en: {
        title: 'EPUB optimizer — reduce EPUB file size losslessly | LibrePub',
        description: 'Make EPUBs smaller in your browser: lossless PNG recompression, JPEG metadata removal, duplicate images, CSS minification and maximum ZIP compression, with device profiles for Kobo, Kindle and more.',
        h1: 'EPUB optimizer',
        lead: 'Large EPUBs load slowly and may exceed device or store limits. The optimizer applies only lossless steps by default: recompressing PNGs, removing JPEG metadata, merging duplicate images, minifying CSS, removing junk files and repacking at maximum compression. Steps that might affect compatibility — removing unused files, unused CSS rules or embedded fonts — are off until you switch them on. You see the size before and after and every change made, and the result is validated so no new errors slip in.',
        steps: [
          'Drop the EPUB and choose the device profile.',
          'Switch on riskier steps only if you need them.',
          'Start. Optimisation runs in your browser.',
          'Compare the sizes and download the smaller copy.',
        ],
        faq: [
          { q: 'Does it reduce image quality?', a: 'Not by default. All default steps are lossless.' },
          { q: 'What do device profiles do?', a: 'They tailor recommendations to the screen size and format limits of Kobo, Kindle, Apple Books, Tolino and PocketBook readers.' },
          { q: 'What if optimisation breaks something?', a: 'The result is validated. If it has errors the original did not have, they are shown in the report.' },
        ],
      },
      tr: {
        title: 'EPUB optimize edici — EPUB dosya boyutunu kayıpsız küçültün | LibrePub',
        description: 'EPUB’ları tarayıcınızda küçültün: kayıpsız PNG yeniden sıkıştırma, JPEG metadata temizliği, yinelenen görseller, CSS küçültme ve en yüksek ZIP sıkıştırması; Kobo, Kindle ve diğerleri için cihaz profilleri.',
        h1: 'EPUB optimize edici',
        lead: 'Büyük EPUB’lar yavaş açılır ve cihaz ya da mağaza sınırlarını aşabilir. Optimize edici varsayılan olarak yalnızca kayıpsız adımları uygular: PNG’leri yeniden sıkıştırmak, JPEG metadata’sını kaldırmak, yinelenen görselleri birleştirmek, CSS’i küçültmek, gereksiz dosyaları kaldırmak ve en yüksek sıkıştırmayla yeniden paketlemek. Uyumluluğu etkileyebilecek adımlar — kullanılmayan dosyaları, kullanılmayan CSS kurallarını veya gömülü fontları kaldırmak — siz açana kadar kapalıdır. Öncesi ve sonrası boyutu ve yapılan her değişikliği görürsünüz; sonuç yeni hata girmemesi için doğrulanır.',
        steps: [
          'EPUB’ı bırakın ve cihaz profilini seçin.',
          'Daha riskli adımları yalnızca gerekiyorsa açın.',
          'Başlatın. Optimizasyon tarayıcınızda çalışır.',
          'Boyutları karşılaştırın ve küçük kopyayı indirin.',
        ],
        faq: [
          { q: 'Görsel kalitesini düşürür mü?', a: 'Varsayılan olarak hayır. Varsayılan adımların hepsi kayıpsızdır.' },
          { q: 'Cihaz profilleri ne yapar?', a: 'Önerileri Kobo, Kindle, Apple Books, Tolino ve PocketBook okuyucularının ekran boyutuna ve format sınırlarına göre uyarlar.' },
          { q: 'Optimizasyon bir şeyi bozarsa?', a: 'Sonuç doğrulanır. Orijinalde olmayan hatalar varsa raporda gösterilir.' },
        ],
      },
    },
  },
  {
    slug: 'text-restoration',
    nav: 'nav.restore',
    island: 'restore',
    related: ['ocr-to-epub', 'pdf-to-epub', 'epub-editor'],
    text: {
      en: {
        title: 'Fix OCR and encoding errors in e-books — text restoration | LibrePub',
        description: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Repair broken characters, mojibake, Turkish letters, split words, page numbers, ligatures and spacing in EPUB and text files. Review every change." : 'Repair broken characters, mojibake, Turkish letters, split words, page numbers, ligatures and spacing in EPUB and text files. Review every change; AI suggestions are optional and off by default.',
        h1: 'Text restoration',
        lead: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Books that went through OCR or a bad encoding are full of small faults: “ÅŸ” instead of “ş”, words split at line ends, page numbers inside paragraphs, “ﬁ” ligatures, stray spaces before punctuation. LibrePub fixes them with deterministic rules, tuned first for Turkish. Certain fixes are applied automatically; uncertain ones are shown side by side so you can accept or reject each one." : 'Books that went through OCR or a bad encoding are full of small faults: “ÅŸ” instead of “ş”, words split at line ends, page numbers inside paragraphs, “ﬁ” ligatures, stray spaces before punctuation. LibrePub fixes them with deterministic rules, tuned first for Turkish. Certain fixes are applied automatically; uncertain ones are shown side by side so you can accept or reject each one. Optional AI suggestions go through strict guardrails and are never applied without your approval.',
        steps: [
          'Drop an EPUB or a text file.',
          'Review the proposed changes, filtered by rule.',
          'Accept or reject each change, or a whole rule at once.',
          'Apply your choices and download a new file.',
        ],
        faq: [
          { q: 'Will it rewrite my book?', a: 'No. The rules only repair characters, spacing and line breaks. Nothing is summarised or reworded.' },
          { q: 'Is AI used?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "No. Local rules repair the text." : 'Only if you ask for it and agree to send the text to the AI service configured on the server. Suggestions that add or drop words, change numbers or rewrite sentences are rejected automatically.' },
          { q: 'Which languages?', a: 'The rules work for any Latin-script language; Turkish has extra rules for its letters and suffixes.' },
        ],
      },
      tr: {
        title: 'E-kitaplardaki OCR ve kodlama hatalarını düzeltin — metin restorasyonu | LibrePub',
        description: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "EPUB ve metin dosyalarındaki bozuk karakterleri, mojibake’yi, Türkçe harfleri, bölünmüş kelimeleri, sayfa numaralarını, ligatürleri ve boşlukları onarın. Her değişikliği inceleyin." : 'EPUB ve metin dosyalarındaki bozuk karakterleri, mojibake’yi, Türkçe harfleri, bölünmüş kelimeleri, sayfa numaralarını, ligatürleri ve boşlukları onarın. Her değişikliği inceleyin; yapay zekâ önerileri isteğe bağlıdır ve varsayılan olarak kapalıdır.',
        h1: 'Metin restorasyonu',
        lead: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "OCR’dan veya hatalı bir kodlamadan geçmiş kitaplar küçük kusurlarla doludur: “ş” yerine “ÅŸ”, satır sonunda bölünmüş kelimeler, paragrafların içinde sayfa numaraları, “ﬁ” ligatürleri, noktalamadan önce fazladan boşluklar. LibrePub bunları önce Türkçe için ayarlanmış deterministik kurallarla düzeltir. Kesin düzeltmeler otomatik uygulanır; emin olunamayanlar yan yana gösterilir ve her birini kabul veya reddedebilirsiniz." : 'OCR’dan veya hatalı bir kodlamadan geçmiş kitaplar küçük kusurlarla doludur: “ş” yerine “ÅŸ”, satır sonunda bölünmüş kelimeler, paragrafların içinde sayfa numaraları, “ﬁ” ligatürleri, noktalamadan önce fazladan boşluklar. LibrePub bunları önce Türkçe için ayarlanmış deterministik kurallarla düzeltir. Kesin düzeltmeler otomatik uygulanır; emin olunamayanlar yan yana gösterilir ve her birini kabul veya reddedebilirsiniz. İsteğe bağlı yapay zekâ önerileri sıkı güvenlik kurallarından geçer ve onayınız olmadan asla uygulanmaz.',
        steps: [
          'Bir EPUB veya metin dosyası bırakın.',
          'Önerilen değişiklikleri kurala göre süzerek inceleyin.',
          'Her değişikliği ya da bir kuralın tamamını kabul veya reddedin.',
          'Seçimlerinizi uygulayın ve yeni bir dosya indirin.',
        ],
        faq: [
          { q: 'Kitabımı yeniden yazar mı?', a: 'Hayır. Kurallar yalnızca karakterleri, boşlukları ve satır sonlarını onarır. Hiçbir şey özetlenmez veya yeniden ifade edilmez.' },
          { q: 'Yapay zekâ kullanılıyor mu?', a: import.meta.env.PUBLIC_LIBREPUB_STATIC === '1' ? "Hayır. Metin cihazınızda kurallara göre onarılır." : 'Yalnızca siz isterseniz ve metnin sunucuda yapılandırılmış yapay zekâ servisine gönderilmesini kabul ederseniz. Kelime ekleyen veya silen, sayıları değiştiren ya da cümleleri yeniden yazan öneriler otomatik olarak reddedilir.' },
          { q: 'Hangi diller?', a: 'Kurallar Latin alfabeli her dilde çalışır; Türkçenin harfleri ve ekleri için ek kurallar vardır.' },
        ],
      },
    },
  },
  {
    slug: 'epub-editor',
    nav: 'nav.edit',
    island: 'editor',
    related: ['epub-metadata-editor', 'epub-validator', 'epub-reader'],
    text: {
      en: {
        title: 'Online EPUB editor — edit chapters, CSS and table of contents | LibrePub',
        description: 'Edit EPUB books in your browser: visual and XHTML source editing with live preview, CSS, chapter order, table of contents, images, cover, fonts, regex search and replace, undo and export.',
        h1: 'EPUB editor',
        lead: 'Open a book and work on it directly: write in the visual editor or in the XHTML source, with a live preview beside it. Reorder chapters by dragging, add and remove them, edit the stylesheet, rebuild or rename table of contents entries, manage images, fonts and the cover, and search and replace across the whole book with regular expressions. Every change can be undone, and the export is validated before you download it.',
        steps: [
          'Drop an EPUB. It is opened in your browser.',
          'Pick a chapter or stylesheet and edit it in source or visual mode.',
          'Rearrange chapters, update the contents and manage images.',
          'Export a new EPUB; it is validated first.',
        ],
        faq: [
          { q: 'Do scripts inside the book run?', a: 'No. The preview is sandboxed and never runs a book’s JavaScript.' },
          { q: 'Is my work saved?', a: 'Your edits live in this browser tab. Export the book to keep them.' },
          { q: 'Can I edit EPUB 2 books?', a: 'Yes. You can also upgrade them to EPUB 3 with the repair tool.' },
        ],
      },
      tr: {
        title: 'Çevrimiçi EPUB editörü — bölümleri, CSS’i ve içindekileri düzenleyin | LibrePub',
        description: 'EPUB kitapları tarayıcınızda düzenleyin: canlı önizlemeli görsel ve XHTML kaynak düzenleme, CSS, bölüm sırası, içindekiler, görseller, kapak, yazı tipleri, regex ile bul-değiştir, geri alma ve dışa aktarma.',
        h1: 'EPUB editörü',
        lead: 'Bir kitabı açın ve doğrudan üzerinde çalışın: görsel editörde ya da XHTML kaynağında yazın, yanında canlı önizleme olsun. Bölümleri sürükleyerek yeniden sıralayın, ekleyin ve kaldırın; stil dosyasını düzenleyin; içindekiler girdilerini yeniden oluşturun veya adlandırın; görselleri, yazı tiplerini ve kapağı yönetin; düzenli ifadelerle tüm kitapta bul-değiştir yapın. Her değişiklik geri alınabilir ve dışa aktarılan dosya indirmeden önce doğrulanır.',
        steps: [
          'Bir EPUB bırakın. Tarayıcınızda açılır.',
          'Bir bölüm veya stil dosyası seçin ve kaynak ya da görsel modda düzenleyin.',
          'Bölümleri yeniden düzenleyin, içindekileri güncelleyin ve görselleri yönetin.',
          'Yeni bir EPUB dışa aktarın; önce doğrulanır.',
        ],
        faq: [
          { q: 'Kitabın içindeki betikler çalışır mı?', a: 'Hayır. Önizleme sandbox içindedir ve bir kitabın JavaScript’ini asla çalıştırmaz.' },
          { q: 'Çalışmam kaydediliyor mu?', a: 'Düzenlemeleriniz bu tarayıcı sekmesinde durur. Saklamak için kitabı dışa aktarın.' },
          { q: 'EPUB 2 kitapları düzenleyebilir miyim?', a: 'Evet. Onarma aracıyla EPUB 3’e de yükseltebilirsiniz.' },
        ],
      },
    },
  },
  {
    slug: 'epub-metadata-editor',
    nav: 'nav.metadata',
    island: 'metadata',
    related: ['epub-editor', 'batch', 'epub-validator'],
    text: {
      en: {
        title: 'EPUB metadata editor — title, author, cover, ISBN, series | LibrePub',
        description: 'Edit EPUB metadata in your browser: title, subtitle, authors, translators, publisher, date, language, ISBN, description, series, subjects, rights and cover. Optional ISBN lookup.',
        h1: 'EPUB metadata editor',
        lead: 'Libraries, stores and readers sort and display books by their metadata. Edit everything in one form — title and subtitle, authors and translators, publisher and date, language, ISBN with check-digit validation, description, series and number, subjects, rights and the cover image. LibrePub writes standard EPUB 3 metadata and the matching EPUB 2 forms readers still look for. You can fill in fields from Open Library by ISBN if you choose to.',
        steps: [
          'Drop the EPUB. Its current metadata fills the form.',
          'Edit the fields and replace the cover if needed.',
          'Save. A new EPUB is written in your browser.',
        ],
        faq: [
          { q: 'Does the ISBN lookup send my book?', a: 'No, only the ISBN you typed is sent to Open Library, and only when you press the button.' },
          { q: 'Can I edit many books at once?', a: 'Yes, use Batch tools to set the same publisher, language, series or rights on several books.' },
          { q: 'Will Calibre and Kobo see the series?', a: 'LibrePub writes both the EPUB 3 collection metadata and the widely used calibre:series fields.' },
        ],
      },
      tr: {
        title: 'EPUB metadata editörü — başlık, yazar, kapak, ISBN, seri | LibrePub',
        description: 'EPUB metadata’sını tarayıcınızda düzenleyin: başlık, alt başlık, yazarlar, çevirmenler, yayınevi, tarih, dil, ISBN, açıklama, seri, konular, haklar ve kapak. İsteğe bağlı ISBN araması.',
        h1: 'EPUB metadata editörü',
        lead: 'Kütüphaneler, mağazalar ve okuyucular kitapları metadata’larına göre sıralar ve gösterir. Her şeyi tek formda düzenleyin — başlık ve alt başlık, yazarlar ve çevirmenler, yayınevi ve tarih, dil, kontrol basamağı doğrulamalı ISBN, açıklama, seri ve sırası, konular, haklar ve kapak görseli. LibrePub standart EPUB 3 metadata’sını ve okuyucuların hâlâ aradığı EPUB 2 karşılıklarını yazar. İsterseniz alanları ISBN ile Open Library’den doldurabilirsiniz.',
        steps: [
          'EPUB’ı bırakın. Mevcut metadata formu doldurur.',
          'Alanları düzenleyin ve gerekirse kapağı değiştirin.',
          'Kaydedin. Tarayıcınızda yeni bir EPUB yazılır.',
        ],
        faq: [
          { q: 'ISBN araması kitabımı gönderir mi?', a: 'Hayır, yalnızca yazdığınız ISBN, yalnızca düğmeye bastığınızda Open Library’ye gönderilir.' },
          { q: 'Birçok kitabı aynı anda düzenleyebilir miyim?', a: 'Evet, birkaç kitaba aynı yayınevini, dili, seriyi veya hakları atamak için Toplu işlem araçlarını kullanın.' },
          { q: 'Calibre ve Kobo seriyi görür mü?', a: 'LibrePub hem EPUB 3 koleksiyon metadata’sını hem de yaygın kullanılan calibre:series alanlarını yazar.' },
        ],
      },
    },
  },
  {
    slug: 'epub-reader',
    nav: 'nav.reader',
    island: 'reader',
    related: ['epub-validator', 'epub-editor', 'convert'],
    text: {
      en: {
        title: 'Online EPUB reader — read e-books in your browser | LibrePub',
        description: 'Read EPUB and KEPUB books in your browser with light, dark and sepia themes, font and size settings, paged or scrolling layout, search, bookmarks and progress. Nothing is uploaded.',
        h1: 'EPUB reader',
        lead: 'Open a book and read it here, privately. Choose a light, dark or sepia theme, the font, text size, line height and margins, and read in pages or as one scrolling column. Jump through the table of contents, search the whole book, set bookmarks and pick up where you left off. The reader is also a quick quality check after converting or editing a book. Book scripts never run.',
        steps: [
          'Drop an EPUB or KEPUB.',
          'Read with your preferred settings.',
          'Bookmarks and your position are remembered in this browser.',
        ],
        faq: [
          { q: 'Is the book uploaded?', a: 'No. It is opened in your browser and stays on your device.' },
          { q: 'Where are bookmarks stored?', a: 'In this browser’s local storage, linked to the book’s identifier. Nothing is sent anywhere.' },
          { q: 'Does it work on phones?', a: 'Yes. Swipe or tap the sides of the page to turn pages.' },
        ],
      },
      tr: {
        title: 'Çevrimiçi EPUB okuyucu — e-kitapları tarayıcınızda okuyun | LibrePub',
        description: 'EPUB ve KEPUB kitapları tarayıcınızda açık, koyu ve sepya temalar, yazı tipi ve boyut ayarları, sayfalı veya kaydırmalı düzen, arama, yer imleri ve ilerleme ile okuyun. Hiçbir şey yüklenmez.',
        h1: 'EPUB okuyucu',
        lead: 'Bir kitabı açın ve burada, gizlice okuyun. Açık, koyu veya sepya temayı, yazı tipini, yazı boyutunu, satır yüksekliğini ve kenar boşluklarını seçin; sayfa sayfa ya da tek sütun kaydırarak okuyun. İçindekilerde gezinin, tüm kitapta arayın, yer imi ekleyin ve kaldığınız yerden devam edin. Okuyucu, bir kitabı dönüştürdükten veya düzenledikten sonra hızlı bir kalite kontrolüdür. Kitap betikleri asla çalışmaz.',
        steps: [
          'Bir EPUB veya KEPUB bırakın.',
          'Tercih ettiğiniz ayarlarla okuyun.',
          'Yer imleri ve konumunuz bu tarayıcıda hatırlanır.',
        ],
        faq: [
          { q: 'Kitap yükleniyor mu?', a: 'Hayır. Tarayıcınızda açılır ve cihazınızda kalır.' },
          { q: 'Yer imleri nerede saklanıyor?', a: 'Bu tarayıcının yerel depolamasında, kitabın tanımlayıcısına bağlı olarak. Hiçbir yere gönderilmez.' },
          { q: 'Telefonlarda çalışır mı?', a: 'Evet. Sayfa çevirmek için kaydırın veya sayfanın kenarlarına dokunun.' },
        ],
      },
    },
  },
  {
    slug: 'batch',
    nav: 'nav.batch',
    island: 'batch',
    related: ['convert', 'epub-optimizer', 'epub-metadata-editor'],
    text: {
      en: {
        title: 'Batch e-book tools — convert, validate, repair many files | LibrePub',
        description: 'Process many e-books at once in your browser: convert, validate, repair, optimise or set metadata on a whole folder of books, then download everything as one ZIP.',
        h1: 'Batch tools',
        lead: 'Have a whole library to clean up? Add many files, choose one operation — convert to a format, validate, repair, optimise, upgrade to EPUB 3 or set shared metadata such as publisher, language or series — and LibrePub works through them one by one in a background worker. Each file gets its own status and report, and you can download the results individually or as a single ZIP.',
        steps: [
          'Drop or choose several files.',
          'Choose the operation and its options.',
          'Process all; files are handled one after another in your browser.',
          'Download the results one by one or as a ZIP.',
        ],
        faq: [
          { q: 'Is there a limit?', a: 'Only your device’s memory. Files are processed one at a time to keep memory use low.' },
          { q: 'Are files uploaded?', a: 'No, batch processing runs in your browser.' },
          { q: 'What if one file fails?', a: 'It is marked as failed with the reason, and the others continue.' },
        ],
      },
      tr: {
        title: 'Toplu e-kitap araçları — birçok dosyayı dönüştürün, doğrulayın, onarın | LibrePub',
        description: 'Birçok e-kitabı tarayıcınızda aynı anda işleyin: bütün bir kitap klasörünü dönüştürün, doğrulayın, onarın, optimize edin veya metadata atayın; ardından hepsini tek ZIP olarak indirin.',
        h1: 'Toplu işlem araçları',
        lead: 'Düzenlenecek koca bir kitaplığınız mı var? Birçok dosya ekleyin, tek bir işlem seçin — bir formata dönüştürme, doğrulama, onarma, optimize etme, EPUB 3’e yükseltme veya yayınevi, dil ya da seri gibi ortak metadata atama — ve LibrePub bunları arka plandaki bir worker’da tek tek işler. Her dosyanın kendi durumu ve raporu olur; sonuçları tek tek veya tek bir ZIP olarak indirebilirsiniz.',
        steps: [
          'Birkaç dosya bırakın veya seçin.',
          'İşlemi ve seçeneklerini belirleyin.',
          'Tümünü işleyin; dosyalar tarayıcınızda sırayla işlenir.',
          'Sonuçları tek tek veya ZIP olarak indirin.',
        ],
        faq: [
          { q: 'Bir sınır var mı?', a: 'Yalnızca cihazınızın belleği. Bellek kullanımını düşük tutmak için dosyalar teker teker işlenir.' },
          { q: 'Dosyalar yükleniyor mu?', a: 'Hayır, toplu işlem tarayıcınızda çalışır.' },
          { q: 'Bir dosya başarısız olursa?', a: 'Nedeniyle birlikte başarısız olarak işaretlenir ve diğerleri devam eder.' },
        ],
      },
    },
  },
];

export const TOOL_BY_SLUG = new Map(TOOLS.map((t) => [t.slug, t]));

/** Main navigation, in the order of the spec. */
export const NAV: { key: UiKey; slug: string }[] = [
  { key: 'nav.convert', slug: 'convert' },
  { key: 'nav.validate', slug: 'epub-validator' },
  { key: 'nav.repair', slug: 'epub-repair' },
  { key: 'nav.restore', slug: 'text-restoration' },
  { key: 'nav.optimize', slug: 'epub-optimizer' },
  { key: 'nav.edit', slug: 'epub-editor' },
  { key: 'nav.metadata', slug: 'epub-metadata-editor' },
  { key: 'nav.reader', slug: 'epub-reader' },
  { key: 'nav.batch', slug: 'batch' },
];
