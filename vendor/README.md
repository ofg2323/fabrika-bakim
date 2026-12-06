# Yerel tarayıcı kütüphaneleri (P3)

Bu klasördeki dosyalar CDN bağımlılığı olmadan QR etiket üretimi ve QR okuma için
paketlenmiştir. Dosyalar tarayıcıda doğrudan (`<script>`) çalışacak şekilde
dağıtılmış sürümlerdir; derleme veya paket yöneticisi gerekmez.

| Dosya | Proje | Lisans |
| :--- | :--- | :--- |
| `qrcode-generator.js` | [kazuhikoarase/qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | MIT |
| `jsQR.js` | [cozmo/jsQR](https://github.com/cozmo/jsQR) | Apache-2.0 |

- `qrcode-generator.js` global `qrcode` fonksiyonunu, `jsQR.js` global `jsQR`
  fonksiyonunu tanımlar.
- Güncelleme yaparken dosyaları aynı adlarla değiştirin; `qr-tools.js` bu global
  adları kullanır. `sw.js` `PRECACHE_ASSETS` ve `fabrika-bakim.html` içindeki
  `?v=` sürümünü artırmayı unutmayın.
- Lisans metinleri ilgili dosyaların başında/gövdesinde korunmuştur.
