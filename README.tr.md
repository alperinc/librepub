<div align="center">

<img src="apps/web/public/librepub-reader.webp" alt="LibrePub sarı e-kitap okuyucu" width="350">

# LibrePub

**E-kitaplarınız için tek bir stüdyo.**

Kitaplarınızı tarayıcınızda dönüştürün, düzenleyin, onarın, doğrulayın ve okuyun.

[![MIT lisansı](https://img.shields.io/badge/lisans-MIT-ffd60a?style=flat-square&labelColor=0b0b0b)](LICENSE)
[![GitHub yıldızları](https://img.shields.io/github/stars/alperinc/librepub?style=flat-square&labelColor=0b0b0b&color=ffd60a)](https://github.com/alperinc/librepub/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-ffd60a?style=flat-square&labelColor=0b0b0b&logo=typescript&logoColor=white)](tsconfig.base.json)

**[LibrePub'ı canlı deneyin](https://librepub.peekdock.com/tr)** · [English](README.md)

[Özellikler](#özellikler) · [PDF dönüştürme](#pdf-dönüştürme) · [Kurulum](#kurulum) · [Testler](#testler)

</div>

LibrePub ücretsiz, açık kaynaklı bir e-kitap stüdyosudur. Kitabınızı sürükleyin veya dosya seçin. Stüdyo biçimi algılar, kullanılabilir işlemleri gösterir ve ilgili aracı açar. Üyelik veya ücretli abonelik gerekmez.

## Özellikler

| Araç | Ne yapar? |
|---|---|
| Dönüştürücü | EPUB, KEPUB, PDF, AZW3, MOBI, DOCX, HTML, Markdown ve TXT arasında dönüştürme. |
| PDF → EPUB | Akışkan metin, başlık, paragraf, dipnot ve görselleri yeniden oluşturma veya taranmış sayfaları görsel olarak koruma. |
| OCR | Tesseract.js ve WebAssembly ile Türkçe ve İngilizce metin tanıma. |
| EPUB doğrulayıcı | Paket, manifest, okuma sırası, gezinme, XHTML, CSS, bağlantılar ve erişilebilirlik için 120'den fazla denetim. |
| EPUB onarım | Güvenli düzeltmeler, riskli düzeltmelerin incelenmesi ve EPUB 2'nin EPUB 3'e yükseltilmesi. |
| EPUB optimizasyon | Görsel sıkıştırma, CSS temizliği, kopyaların kaldırılması ve cihaz profilleri. |
| EPUB editörü | Canlı önizlemeyle XHTML, stil, bölüm sırası ve içindekiler düzenleme. |
| Metadata editörü | Başlık, yazar, kapak, seri, dil, tanımlayıcı ve konu düzenleme. |
| Metin onarımı | Bozuk karakterleri, OCR hatalarını ve bölünmüş kelimeleri kurallarla düzeltme. İsteğe bağlı yapay zekâ için sunucu yapılandırması gerekir. |
| EPUB okuyucu | Açık, koyu ve sepya temalar, yer imleri ve okuma konumunun kaydedilmesi. |
| Toplu işlem | Birden çok kitabı dönüştürme, doğrulama, onarma veya optimize etme ve sonuçları ZIP olarak indirme. |

Türkçe ve İngilizce arayüz. Dosya seçildiğinde veya sürüklendiğinde, kitap algılanırken veya açılırken yükleme penceresi gösterilir. Desteklenen işlemlerde iptal ve hata sonrası yeniden deneme seçenekleri bulunur. Tarayıcı depolaması kullanılamazsa araç doğrudan açılabilir.

## PDF dönüştürme

PDF içeriğine uygun yöntemi seçin.

| PDF türü | Önerilen yöntem |
|---|---|
| Dijital roman ve düz yazı | PDF → EPUB ve roman modu. Bölüm başlıkları, diyaloglar, şiirler, alıntılar ve paragraflar yeniden oluşturulur. |
| Taranmış metin | OCR → EPUB. Türkçe, İngilizce veya iki dil birden seçilebilir. Statik sitede metin tanıma cihazınızda çalışır. |
| Manga, çizgi roman ve görsel ağırlıklı taramalar | OCR kapalı PDF → EPUB. Orijinal sayfa görselleri sabit düzenli EPUB içinde korunur. Her tarama sayfası ayrı bir okuma öğesidir. |

PDF düzeni kurallar ve sezgisel yöntemlerle analiz edilir. Karmaşık tipografi, sıra dışı düzenler ve düşük kaliteli taramalar elle düzenleme gerektirebilir. OCR zaman alabilir, büyük dosyalar cihaz belleğiyle sınırlıdır. Tarayıcı OCR motorunu ve dil modellerini gerektiğinde indirir.

### Desteklenen biçimler

| Biçim | Okuma | Yazma |
|---|:---:|:---:|
| EPUB 2 / 3 | Evet | Evet (EPUB 3) |
| KEPUB (Kobo) | Evet | Evet |
| PDF | Evet | Evet |
| AZW3 (KF8) / MOBI | Evet | Evet |
| DOCX | Evet | Evet |
| HTML / Markdown / TXT | Evet | Evet |
| FB2, RTF, DjVu, KFX | Yalnızca algılama | Hayır |
| DRM korumalı dosyalar | Yalnızca algılama | Hayır |

Kindle kaynaklı dosyalarda ve fiziksel e-okuyucularda daha geniş testlere ihtiyaç var. [Özellik matrisi](FEATURE_MATRIX.md) ve [yol haritası](ROADMAP.md) ayrıntıları içerir.

## Gizlilik ve çalışma biçimi

- Canlıdaki statik stüdyoda OCR, dönüştürme, okuma, doğrulama ve onarım tarayıcıda gerçekleşir.
- Her indirme yeni bir dosyadır. Orijinal dosyanızın üzerine yazılmaz.
- Üyelik gerekmez ve DRM kaldırma özelliği yoktur.
- İsteğe bağlı sunucu işlemlerinde seçilen kitap onayınızla sunucuya gönderilebilir. Yapay zekâ yapılandırma gerektirir ve statik sitede kapalıdır.

## Kurulum

### Statik barındırma (Windows Plesk / IIS dahil)

Derleme yapılan bilgisayarda Node.js 22 veya üzeri gerekir. Yayın sunucusunda statik dosya sunumu yeterlidir. Windows hosting hesabına Python, Node.js veya Tesseract kurmanız gerekmez.

```powershell
git clone https://github.com/alperinc/librepub.git
cd librepub
npm ci
.\build-plesk.ps1
```

Oluşturulan Plesk ZIP arşivinin içeriğini sitenizin belge köküne yükleyin. IIS için URL Rewrite ve paketteki web.config gerekir. [Türkçe Plesk rehberi](PLESK-TR.md) ve [sunucu kurulum rehberi](docs/self-hosting.md).

### Docker ve isteğe bağlı sunucu

```bash
docker compose up -d --build
# http://127.0.0.1:8080
```

### Geliştirme

```bash
npm ci
npm run build
npm run dev:web
# http://localhost:4321
```

İsteğe bağlı Node sunucusu için derlemeden sonra npm run serve komutunu çalıştırın.

## Testler

```bash
npm test
npm run typecheck
npm run build
npx playwright install chromium
npm run test:e2e
```

Birim ve entegrasyon testleri dönüştürme, EPUB bütünlüğü, PDF düzeni, OCR bağdaştırıcıları ve sunucu davranışını kapsar. Tarayıcı regresyon testleri dosya yükleme, depolama hatasından kurtulma, okuyucu ve araçlar arası dosya aktarımını denetler. Statik OCR testleri Türkçe, İngilizce, iki dil ve boş sayfaları kapsar (PUBLIC_LIBREPUB_STATIC=1 ve statik web derlemesiyle çalıştırılır).

[EPUBCheck test düzeneği](scripts/epubcheck.mjs) üretilen örnek EPUB dosyalarını bağımsız olarak denetler. Bazı kitaplar elle inceleme gerektirebilir.

## Proje yapısı

| Klasör | Görevi |
|---|---|
| packages/core | TypeScript dönüştürme, doğrulama, onarım, PDF analizi ve EPUB motoru. |
| apps/web | Astro arayüzü, Preact araçları ve tarayıcı işçileri. |
| packages/server | İsteğe bağlı Fastify API, iş kuyruğu, Tesseract ve yapay zekâ bağdaştırıcıları. |
| deploy/iis | Windows IIS yapılandırması. |
| e2e | Playwright tarayıcı testleri. |

[Mimari](ARCHITECTURE.md), [güvenlik](SECURITY.md) ve [üçüncü taraf lisansları](THIRD_PARTY_LICENSES.md).

## Katkı

Hata bildirimleri, paylaşma izniniz olan örnek dosyalar, çeviriler, e-okuyucu testleri ve pull request'ler için [katkı rehberine](CONTRIBUTING.md) göz atın. LibrePub işinize yaradıysa GitHub'da yıldız vererek destek olabilirsiniz.

## Lisans

[MIT](LICENSE). Paketlenen fontlar SIL Open Font License 1.1 kapsamındadır. Diğer üçüncü taraf bileşenlerin [kendi lisansları](THIRD_PARTY_LICENSES.md) geçerlidir.
