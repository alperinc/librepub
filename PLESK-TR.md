# LibrePub Plesk sürümü

Sunucuda Python, Node.js veya Tesseract kurulmaz. Bu paket Windows IIS ve URL Rewrite ile alan adının kökünde çalışır.

## Yayınlama

1. Mevcut sitenin dosyalarını web kökünün dışında yedekleyin.
2. Yalnızca LibrePub-Plesk-OCR.zip içeriğini librepub.peekdock.com belge köküne çıkarın. index.html, web.config, _astro, ocr ve pdfjs aynı seviyede olmalı. Kaynak kod arşivini web köküne koymayın.
3. Önce yeni varlıkları, sonra HTML ve web.config dosyalarını güncelleyin. Cloudflare eski HTML sunuyorsa ilgili sayfaların önbelleğini temizleyin.
4. /tr/ocr-to-epub sayfasında bir tarama deneyin. OCR sırasında /ocr/ altından worker, motor ve dil dosyaları yüklenir. /api/health gerekmez. Önbellek henüz dolmadıysa indirme için bağlantı gerekir.
5. /tr/pdf-to-epub sayfasında manga için OCR kapalı kalsın. Büyük kitaplar cihaz belleğiyle sınırlıdır. Metin tanıma çizimleri korumayı amaçlamaz.

## Yeniden derleme

Windows üzerinde Node.js 22 veya daha yeni bir sürümle proje kökünde npm ci çalıştırın. Ardından PowerShell üzerinden .\build-plesk.ps1 çalıştırın. Betik PUBLIC_LIBREPUB_STATIC=1 ile derler ve zaman damgalı ZIP üretir. Standart sunuculu kurulum için docs/self-hosting.md geçerlidir.

OCR motoru ve modeller apps/web/public/ocr içindedir. İşçi protokolü Tesseract.js 6.0.1 ile test edilmiştir. Motoru güncellerken tarayıcı testlerini yeniden çalıştırın. Statik sürümde yapay zekâ önerileri devre dışıdır, kural tabanlı onarım kullanılabilir.
