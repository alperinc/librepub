<div align="center">

<img src="apps/web/public/og.png" alt="LibrePub — e-kitapları dönüştürün, doğrulayın, onarın, düzenleyin ve okuyun" width="760">

# LibrePub

**Tarayıcınızda çalışan açık kaynak e-kitap stüdyosu.**
EPUB, PDF, KEPUB, AZW3 ve daha fazlasını dönüştürün, doğrulayın, onarın, düzenleyin ve okuyun. Yükleme yok, hesap yok.

[![MIT lisansı](https://img.shields.io/badge/lisans-MIT-ffd60a?style=flat-square&labelColor=0b0b0b)](LICENSE)
[![GitHub yıldızları](https://img.shields.io/github/stars/alperinc/librepub?style=flat-square&labelColor=0b0b0b&color=ffd60a)](https://github.com/alperinc/librepub/stargazers)
[![EPUBCheck](https://img.shields.io/badge/W3C%20EPUBCheck-ge%C3%A7iyor-ffd60a?style=flat-square&labelColor=0b0b0b)](scripts/epubcheck.mjs)
[![İzleme yok](https://img.shields.io/badge/izleme-yok-ffd60a?style=flat-square&labelColor=0b0b0b)](SECURITY.md)
[![Katkılara açık](https://img.shields.io/badge/PR-a%C3%A7%C4%B1k-ffd60a?style=flat-square&labelColor=0b0b0b)](CONTRIBUTING.md)

**[▶ Canlı deneyin: librepub.peekdock.com](https://librepub.peekdock.com/tr)**

[Özellikler](#özellikler) · [Ekran görüntüleri](#ekran-görüntüleri) · [Hızlı başlangıç](#hızlı-başlangıç) · [Nasıl çalışır](#nasıl-çalışır) · [Katkı](#katkı) · [English](README.md)

</div>

<br>

![LibrePub ana sayfası: kaynak ve hedef biçimi seçin, kitabı bırakın](docs/images/home.png)

## Neden LibrePub?

- **Kitaplarınız cihazınızda kalır.** Dönüştürme, doğrulama, onarım, düzenleme ve okuma tarayıcınızın içinde, bir Web Worker'da çalışır. Siz bir sunucu işi (OCR, çok büyük dosyalar) seçmedikçe hiçbir şey yüklenmez ve sayfa işin nerede yapıldığını her zaman gösterir.
- **Gerçek, denetlenmiş dönüşümler.** Üretilen EPUB'lar test düzeneğinde W3C EPUBCheck'ten geçer. Bugüne kadar EPUBCheck'in bulduğu her hata bir doğrulama denetimine, bir onarıma ve bir regresyon testine dönüştü.
- **Sadece dönüştürmez, onarır.** Anlaşılır mesajlarla 120'den fazla denetim yapar. Güvenli düzeltmeleri kendisi uygular, riskli olanlar için onayınızı bekler.
- **Beş araç yerine tek stüdyo.** Dönüştürücü, doğrulayıcı, onarım, optimizasyon, metin restorasyonu, editör, metadata editörü, okuyucu ve toplu işlem bir arada.
- **Ücretsiz ve dürüst.** MIT lisanslı; reklam, izleme ve hesap yok. Yapay zekâ varsayılan olarak kapalıdır ve her işten önce onay ister. Kitaplarınız asla yapay zekâ eğitiminde kullanılmaz. DRM kaldırma yoktur.

## Özellikler

| | |
|---|---|
| 🔁 **Dönüştür** | EPUB, KEPUB, PDF, MOBI, AZW3, DOCX, HTML, Markdown ve TXT'yi EPUB 3, KEPUB, AZW3, MOBI, PDF, DOCX, HTML, Markdown ve TXT'ye dönüştürür. PDF → EPUB bölümleri, başlıkları, paragrafları, dipnotları ve görselleri yeniden kurar. EPUB → PDF gerçek bir dizgi motorudur: heceleme, sayfa başlıkları, sayfa numaraları ve içindekiler. |
| 🔎 **Doğrula** | Paket, OPF, gezinme, XHTML, CSS, bağlantılar, görseller ve erişilebilirlik için 120'den fazla denetim. Dört önem düzeyi vardır, dosya ve satır gösterilir ve çoğu sorun için bir düzeltme sunulur. |
| 🛠️ **Onar** | Güvenli düzeltmeler otomatik, riskli olanlar yalnızca siz inceledikten sonra uygulanır. EPUB 2'yi EPUB 3'e yükseltir. Orijinal dosyanızın üzerine asla yazılmaz. |
| 🧹 **Optimize et** | Kayıpsız görsel sıkıştırma, CSS temizliği, kopyaların kaldırılması; Kobo, Kindle, Apple Books, Tolino ve PocketBook için cihaz profilleri. |
| ✍️ **Metni onar** | Bozuk karakterleri, mojibake'yi, bölünmüş kelimeleri ve OCR hatalarını Türkçe profiliyle düzeltir. İsteğe bağlı yapay zekâ restorasyonu (OpenAI uyumlu, Qwen veya yerel Ollama) her iş için onayınızı ister. |
| 🔤 **OCR** | Taranmış PDF'ler temizlenir (eğiklik düzeltme, gürültü giderme, kırpma) ve sunucuda Türkçe ile İngilizce için ayarlanmış Tesseract ile tanınır. |
| 📝 **Düzenle** | Canlı önizlemeli kod editörü ve görsel mod. Bölüm sıralama, içindekiler, stiller, görseller, fontlar, kitap genelinde bul ve değiştir, geri al/yinele, dışa aktarmadan önce doğrulama. |
| 🏷️ **Metadata** | Başlık, yazarlar, seri, dil, tanımlayıcılar, konular ve kapak. |
| 📖 **Oku** | Sayfalı veya kaydırmalı okuyucu: açık, koyu ve sepya temalar, arama, yer imleri ve kaldığınız yerin kaydı. |
| 📦 **Toplu işlem** | Yüzlerce kitabı aynı anda dönüştürün, doğrulayın, onarın veya optimize edin; sonucu ZIP olarak indirin. |
| 🌍 **Diller** | Türkçe ve İngilizce arayüz; yeni çevirilere açığız. |

### Biçimler

| Biçim | Okuma | Yazma | Not |
|---|:---:|:---:|---|
| EPUB 2 / 3 | ✅ | ✅ | EPUB 3.3 çıktı |
| KEPUB (Kobo) | ✅ | ✅ | |
| PDF | ✅ | ✅ | Dijital ve taranmış (OCR) girdi; dizilmiş çıktı |
| AZW3 (KF8) / MOBI | ✅ | ✅ | Yerel yazıcılar; [Kindle cihazlarda test desteği arıyoruz](ROADMAP.md) |
| DOCX | ✅ | ✅ | |
| HTML / Markdown / TXT | ✅ | ✅ | |
| FB2, RTF, DjVu, KFX | tanınır | — | Biçim tanınır ve açıklanır |
| DRM korumalı dosyalar | tanınır | — | Neden işlenemediği açıklanarak reddedilir. LibrePub DRM kaldırmaz. |

Her özelliğin durumu ve onu kanıtlayan test: [FEATURE_MATRIX.md](FEATURE_MATRIX.md).

## Ekran görüntüleri

| Doğrulama raporu | Canlı önizlemeli editör |
|---|---|
| ![Dosya, satır ve "onarılabilir" işaretiyle hataları listeleyen doğrulama raporu](docs/images/validator.png) | ![Bölüm listesi, XHTML kaynağı ve önizlemeyle EPUB editörü](docs/images/editor.png) |
| **Okuyucu (koyu tema)** | **Koyu tema** |
| ![İlerleme çubuğuyla bir bölümü gösteren okuyucu](docs/images/reader.png) | ![Koyu temada LibrePub ana sayfası](docs/images/home-dark.png) |

## Hızlı başlangıç

**Docker** (stüdyo, API ve Tesseract OCR tek konteynerde):

```bash
git clone https://github.com/alperinc/librepub.git
cd librepub
docker compose up -d --build
# http://127.0.0.1:8080 adresini açın
```

**Kaynaktan** (Node.js 22 veya üstü):

```bash
npm install
npm run build
npm run serve        # http://127.0.0.1:8080
```

Sunucu ayarları, OCR kurulumu ve ters vekil sunucu notları: [docs/self-hosting.md](docs/self-hosting.md).

## Nasıl çalışır

```mermaid
flowchart LR
  F[Kitabınız] --> W["Tarayıcıdaki motor<br/>(Web Worker)"]
  W -->|dönüştür · doğrula · onar<br/>düzenle · optimize et · oku| O[İndirdiğiniz yeni dosya]
  W -.->|yalnızca siz seçerseniz:<br/>OCR, çok büyük dosyalar| S["LibrePub sunucusu<br/>dosyalar 30 dk sonra silinir"]
  S -.-> O
```

- **`packages/core`**: TypeScript ile yazılmış, yerel (native) bağımlılığı olmayan motor. ZIP, XML, EPUB, PDF, MOBI/AZW3 ve DOCX'in yanı sıra doğrulayıcı, onarım, optimizasyon, dizgi, restorasyon ve OCR bağdaştırıcılarını içerir. Hem tarayıcıda hem Node'da çalışır.
- **`apps/web`**: Preact adalarıyla kurulmuş, sıkı İçerik Güvenliği Politikası'na (CSP) sahip Astro statik sitesi.
- **`packages/server`**: iş kuyruğu, worker thread'ler ve Tesseract içeren, herkese açık barındırmaya göre sıkılaştırılmış Fastify API'si.

Tasarım kararları: [ARCHITECTURE.md](ARCHITECTURE.md) · Güvenlik modeli: [SECURITY.md](SECURITY.md)

## Katkı

Her boyutta katkıya açığız: örnek dosyalı hata bildirimleri, çeviriler, Kindle ve Kobo cihaz testleri, yeni doğrulama denetimleri ya da koca bir araç. [CONTRIBUTING.md](CONTRIBUTING.md) ve [yol haritasındaki](ROADMAP.md) açık maddelerle başlayın.

```bash
npm install
npm run dev:web      # stüdyo: http://localhost:4321
npm test             # birim ve entegrasyon testleri
```

## İlkeler

- Orijinal dosyanızın üzerine asla yazılmaz; her işlem yeni bir dosya üretir.
- DRM kaldırma yok. Korumalı dosyalar tanınır ve neden işlenemedikleri açıklanır.
- İzleme yok, hesap yok, gereksiz kişisel veri yok.
- Yapay zekâ isteğe bağlıdır, varsayılan olarak kapalıdır ve her iş için onay ister. Kitaplar asla eğitimde kullanılmaz.

## Projeye destek olun

LibrePub işinize yaradıysa **bir ⭐ verin**. Diğer okurların, yazarların ve yayıncıların onu bulmasının en kolay yolu bu. Okuma grubunuzla ya da yayın ekibinizle paylaşmanız da çok yardımcı olur.

<a href="https://star-history.com/#alperinc/librepub&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=alperinc/librepub&type=Date&theme=dark">
    <img alt="LibrePub yıldız geçmişi" src="https://api.star-history.com/svg?repos=alperinc/librepub&type=Date" width="600">
  </picture>
</a>

## Lisans

[MIT](LICENSE). Paketlenen fontlar SIL Open Font License 1.1 altındadır; tüm bağımlılıklar [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) dosyasında listelenir.
