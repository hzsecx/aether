# Aether Enterprise UI/UX redesign plan

Source: shared ChatGPT post `https://chatgpt.com/s/t_6b2545b478b081918ff74c6e3cd936ba` (74.789 karakter, gömülü 33.830 karakterlik 42 bölümlük prompt). Bu dosya uygulama planıdır; onaydan önce kod değişikliği yapılmadı.

> **Durum:** Kullanıcı 18.12.2026 tarihinde **Seçenek C** kapsamını onayladı ("kapsamlıysa kapsamlı yapalım"). Uygulama sözleşmesi `docs/ui-ux-enterprise-contract.md` dosyasındadır. Seçenek C'de terminal/container runtime, task/notification/settings/MFA/security/usage/GitHub API'leri, workspace dosya-editör API'leri ve tüm yeni ekranlar dahildir; sandboxed terminal komut konsolu `terminal-runtime.mjs` ile, kalan izolasyon iyileştirmeleri ise `docs/enterprise-gap.md` ve `docs/ui/` raporlarındaki şeffaf notlarla takip edilir.

## 1. İncelenen kaynak ve mevcut durum

### Paylaşımdaki ana öneriler

- Premium dark-first developer-tool estetiği; Linear, Cursor, GitHub, Vercel, Raycast, VS Code, Warp, zed, Coder, OpenHands ve Figma referansları; birebir kopya değil özgün Aether kimliği.
- Önerilen görsel kimlik: `#0A0A0C` zemin, `#0E0E11` sidebar, `#121216` panel, `#18181C` yükseltilmiş yüzey, `#818CF8` accent; 4px spacing, 6/8/12px radius, 13-14px gövde, 13px kod/terminal; 44-48px top bar.
- 42 bölüm: design system, 7 tema, app shell, top bar, sidebar, AI chat/composer, streaming durumları, tool kartları, session yönetimi, workspace/IDE, file explorer, terminal, source control, code review, agent inspector, subagent/plan, admin dashboard, user/permission yönetimi, security center, command palette, global search, notification center, auth, settings, responsive, loading/empty/error, motion, accessibility, performans, frontend güvenliği, component mimarisi, browser testleri, E2E, 12 faz ve teslim dosyaları.
- Prompt açıkça şunları yasaklıyor: sahte metrik, çalışmayan buton, backend desteklemeyen özelliği varmış gibi göstermek, mevcut özellikleri bozmak, gereksiz framework/kütüphane göçü.

### Mevcut Aether frontend envanteri

- `public/index.html` (421 satır), `public/style.css` (2.683 satır), `public/app.js` (3.558 satır); build adımı ve npm bağımlılığı yok; native ES module + CSS + SSE.
- Mevcut ekranlar ve özellikler: auth/setup ekranı, admin/developer rolleri, proje listesi, oturum listesi, sohbet + Markdown + tool kartları + reasoning + plan + subagent paneli, model/effort seçimi, context usage, komut paleti (`/`), workspace modalı, admin modalı (Users, Projects+Permissions, Changes, Audit), changes modalı (diff + submit), tema (light/dark + 4 accent), Ctrl+K (composer focus), Ctrl+N (yeni oturum).
- Mevcut backend sözleşmesi: `/api/auth/*`, `/api/users`, `/api/projects`, `/api/projects/:id/{permissions,sync,workspace,workspace/diff,submit,sessions}`, `/api/change-requests/*`, `/api/audit`, `/api/sessions/*`, `/api/events` (SSE), admin workspace/folder API'leri.
- Mevcut otomasyon: API 41/41, çok kullanıcılı E2E 23/23 + 24/24, deploy modları 11/11; CDP tabanlı tarayıcı test yardımcısı; `docs/multiuser-api.md` ve `docs/workspace-api.md` sözleşmeleri.

### Gerçekçi teknoloji kararı

- Vanilla HTML/CSS/JS ve sıfır runtime bağımlılığı korunacak. React/Vite/Tailwind/Monaco/xterm/Shiki zorunlu değil; gerçek ihtiyaç doğmadan eklenmeyecek.
- İkonlar tek set (Lucide tarzı, yerel inline SVG sprite) olarak kullanılacak; CDN yok.
- Fontlar sistem yığını ile başlayacak; istenirse sonraki fazda self-host Geist/Inter veya mevcut sistem fontları korunacak, üçüncü taraf font isteği olmayacak.
- Mevcut ID'ler ve davranışlar korunacak (test sözleşmeleri); yeni component'lerde eski ID'ler alias olarak tutulacak.
- Backend desteklemeyen özellikler için UI'da sahte buton/metrik olmayacak; sadece gerçek API verisi gösterilecek, eksikler `docs/` içinde API sözleşmesi olarak belgelenecek.

## 2. Backend'e bağlı olan ve şimdilik ertelenen özellikler

| Özellik | Neden şimdi yok | Plan |
|---|---|---|
| File explorer / kod editörü / revert | Workspace dosya listeleme, okuma, yazma ve revert endpoint'i yok; ACL filtreli güvenli API gerekir | API sözleşmesi yazılacak; onay olursa ACL filtreli `GET /api/projects/:id/workspace/files` + read-only görüntüleme ile başlanır |
| Terminal paneli | Gerçek terminal backend'i ve izole runtime yok; host shell açmak güvenlik ihlali | Container/OS izolasyonu tamamlanmadan kesinlikle açılmayacak |
| Görev yönetimi (Tasks/kanban) | Task API'si yok | API sözleşmesi + ileri faz |
| AI maliyet/bütçe, token limitleri | Runtime sadece context/usage veriyor; maliyet kaynağı ve limit API'si yok | Gerçek token/context verisi gösterilecek; maliyet uydurulmayacak |
| Security Center canlı olayları | Login denemeleri, IP, aktif oturum, güvenlik olayı API'si yok | Mevcut `audit` kayıtları gerçek veriyle gösterilecek; diğerleri için API sözleşmesi |
| GitHub branch/PR yönetimi sayfası | Branch listesi, PR listesi, webhook, GitHub App API'si yok | Mevcut CR push sonucu/PR linki gösterilecek; geri kalanı API sözleşmesi |
| Sistem monitoring (CPU/RAM/disk) | Backend metrik endpoint'i yok | Küçük bir `GET /api/system/metrics` backend işi onay verilirse eklenebilir; aksi halde gösterilmez |
| Sunucu taraflı settings, bildirim geçmişi, MFA | API yok | Kullanıcı tercihleri localStorage; bildirim geçmişi client-side gerçek olaylardan; MFA ileri faz |
| Kullanıcı aktif oturumları / IP / e-posta / askıya alma | Kullanıcı modelinde yok | Sadece mevcut `active`, rol, oluşturma tarihi gösterilir |

## 3. Uygulama planı (fazlar)

### Faz 0 — Audit ve baseline

- Bütün ekranların, API çağrılarının, SSE event'lerinin, ID'lerin ve localStorage anahtarlarının envanteri.
- 1440x900, 1920x1080, 1366x768 ve 390x844'te mevcut ekran görüntüleri; `docs/ui/frontend-audit.md`.
- Mevcut testlerin yeşil olduğunu doğrulama; kırılacak ID/selector listesi.

### Faz 1 — Design system ve görsel kimlik

- Merkezi token'lar: renk, yüzey, border, metin, accent, success/warn/error/info; 4px spacing; radius; gölge; focus ring; motion süreleri; `prefers-reduced-motion`.
- Dark-first varsayılan; light/dark + accent korunur; tema seçici: Aether Dark, Aether Light, Midnight, Graphite, Emerald, Nord, High Contrast (token tabanlı, mevcut `data-theme`/`data-accent` uyumlu).
- Tipografi: başlık 24-28, bölüm 16-18, gövde 13-14, metadata 12, kod 13; mono/sans sistem yığını.
- Logo/favicon: paylaşımdaki Aether SVG işareti; wordmark ve uygulama başlığı.
- CSS'i `public/styles/` altında mantıksal dosyalara ayırma (tokens, base, themes, layout, components, features); build gerektirmeyen `<link>`/`@import` yapısı; `style.css` geçiş sürecinde korunur.

### Faz 2 — App shell, top bar, sidebar, responsive iskelet

- Tam ekran app shell: 48px top bar, sol nav rail/sidebar, orta ana içerik, sağ inspector, alt durum çubuğu.
- Top bar: Aether logosu, proje/workspace breadcrumb, aktif branch (varsa gerçek veri), bağlantı durumu (connecting/connected/disconnected/error), çalışan agent sayısı, global arama butonu, bildirim butonu, tema menüsü, kullanıcı menüsü (rol, admin paneli, çıkış).
- Sidebar: Home/Overview, Sessions, Projects, Changes (varsa), admin bölümleri (Users, Projects & Permissions, Reviews, Audit); rol bazlı görünürlük backend yetkisini değiştirmez.
- Sürüklenebilir sidebar/inspector genişlikleri ve localStorage; distraction-free/chat odak modu; panel gizleme.
- Mobil: sidebar/chat/inspector sekmeleri; yatay taşma yok.
- Mevcut `#new-session`, `#open-workspace`, `#project-list`, `#session-list`, `#workspace-label`, `#admin-btn`, `#logout-btn` ID'leri korunur.

### Faz 3 — Auth ekranı, sohbet, composer, streaming, tool kartları

- Auth ekranı: sade kurumsal kart, logo, username/password, göster/gizle, loading, erişilebilir hata, setup modu; password manager uyumluluğu; mevcut `auth-*` ID'leri.
- Chat mesajları: başlıkta rol/model/zaman (gerçek veri varsa), Markdown, kod bloğu copy, dosya referansı vurgusu, tool sonuçları, token/context chip'leri; gereksiz büyük balon yok.
- Composer: otomatik büyüyen textarea, model/effort kontrolleri kompakt, context ring/usage, `/` komut menüsü, send/stop, oturum bazlı taslak (localStorage), Enter/Shift+Enter davranışı; `@` dosya referansı backend dosya listesi olmadığı için bu fazda eklenmez (API sözleşmesi belgelenir).
- Streaming: gerçek ACP/server event'lerinden durum göstergesi (thinking, tool çalışıyor, retry, cancelled, failed, disconnected), auto-scroll yalnızca kullanıcı alttaysa, "sona git" butonu, SSE reconnect/backoff ve duplikasyon önleme; mevcut incremental render korunur.
- Tool kartları: kompakt başlık satırı + genişletilebilir input/output, durum, süre, hata metni, copy; tool output güvenilmeyen içerik olarak escape edilir.
- Agent inspector: model/provider/effort/context/token/son tur süresi/plan/aktif subagent gerçek verileriyle kompakt; olmayan maliyet/limit gösterilmez.
- Subagent ve plan panelleri: durum, görev, süre, aktif tool, hata; gerçek runtime verisi.

### Faz 4 — Sessions, workspaces, changes ve code review

- Session sidebar: arama, zaman grupları (Today/Yesterday/Last 7 days/Older), aktif/çalışan göstergesi, pin (localStorage), fork/export/delete/attach mevcut davranışları.
- Projects/Workspace: proje seçici, workspace yolu, admin için mevcut klasör tarayıcı; developer için sadece kendi workspace bilgisi ve diff.
- Changes modalı: dosya listesi, ekleme/silme sayıları, dosya filtresi/arama, unified diff satır numaraları, +/− işaretleri (yalnızca renge bağlı değil), binary/truncated durumları, collapse/expand, yetkisiz dosya uyarısı, submit mesajı; revert API'si yoksa revert butonu yok.
- Admin code review: change listesi arama/filtre/durum; detayda dosyalar, patch'ler, yorum, approve/reject, push, branch/commit/PR linki, conflict/error durumu; Overview/Files Changed/Activity gerçek verilerle; validation/test sekmeleri backend olmadığı için gösterilmez veya "API bekleniyor" olarak dokümante edilir.
- CR durumları: mevcut `pending`, `approved`, `rejected`, `pushed`, `push_failed`; `changes_requested` gibi backend'de olmayan durumlar eklenmez.

### Faz 5 — Admin paneli

- Users: arama/filtre/sıralama/sayfalama, rol ve durum, oluşturma, aktif/pasif, şifre sıfırlama, silme; son admin koruması; field-level doğrulama; etki açıklamaları.
- Projects: proje tablosu, repo/branch/base SHA, sync/delete, oluşturma; hata durumları.
- Permissions: mevcut glob yazma ACL editörü korunur; kullanıcı/proje seçimi, path listesi, geçersiz glob doğrulaması; "effective permissions" önizlemesi backend'den gelen `allowedPaths` ile veya onaylanırsa yeni effective-permissions endpoint'iyle.
- Audit: tablo + tarih/aktör/aksiyon/proje filtresi; hassas veri maskeli; Security Center adı altında yalnızca gerçek audit olayları.
- Overview: gerçek sayılar (kullanıcı, proje, bekleyen review, oturum, son olaylar); sistem metrikleri backend endpoint'i onaylanırsa; aksi halde yok.

### Faz 6 — Command palette, global search, notifications, settings

- Command palette: `Ctrl/Cmd+K`; aksiyonlar: yeni oturum, oturum değiştir, proje aç, changes aç, admin paneli (yetkili), tema değiştir, composer'a odaklan, workspace aç (admin), yardım; fuzzy arama, klavye navigasyonu, kısayol ipuçları. Mevcut Ctrl+K composer davranışı bu değişiklikle `Alt+K` (veya `Ctrl+Shift+K`) olur ve arayüzde duyurulur.
- Global search: şimdilik gerçek client-side veri üzerinde (oturumlar, projeler, admin için change request/audit); backend arama endpoint'i yoksa dosya/kullanıcı araması yok.
- Notification center: SSE ve kullanıcı aksiyonlarından oluşan gerçek bildirim listesi; okundu durumu localStorage; kalıcı sunucu bildirimleri API sözleşmesiyle ertelenir.
- Settings modalı: tema, accent, panel genişlikleri, density, font boyutu, motion, kısayol listesi; tümü client-side; global/sunucu ayarları için API yok.

### Faz 7 — Responsive, accessibility, performance, güvenlik

- Test çözünürlükleri: 1920x1080, 2560x1440, 1440x900, 1366x768, 1024x768, 768x1024, 390x844; mobilde drawer/tab; yatay scroll yok.
- WCAG 2.2 AA: semantic HTML, aria-label/role, focus trap ve focus restoration, görünür focus, keyboard navigation, form label/error, kontrast >= 4.5:1, `prefers-reduced-motion`, renkle tek başına anlatmama, canlı bölge gürültüsünü sınırlama.
- Performans: streaming'de layout zıplaması yok, gereksiz full render yok, debounce, event listener cleanup, SSE cleanup, uzun sohbetlerde ölçüm; gerekirse mesaj listesi için pencereleme; büyük tablolar için sayfalama.
- Güvenlik: Markdown/tool output escaping denetimi, `javascript:`/dış link kontrolü, localStorage'da token/parola yok, CSP başlıkları için backend önerisi; UI gizleme güvenlik önlemi sayılmaz.
- Tema geçişleri tüm component'lerde tutarlı; dark-first, light ve high-contrast.

### Faz 8 — Test, dokümantasyon ve teslim

- Mevcut API testleri (41/41), deploy modları (11/11), çok kullanıcılı E2E korunur.
- Yeni tarayıcı E2E: login/logout, setup, oturum oluşturma/değiştirme, streaming, tool kartı, cancel, admin tabloları, permission, change review, tema, command palette, responsive, hata durumları.
- Ekran görüntüleri ve görsel regression: login, developer/chat, streaming, tool, inspector, changes, review, admin dashboard/users/permissions/audit, command palette, mobil.
- Erişilebilirlik ve performans raporu; test edilmeyen özellik başarılı gösterilmez.
- Teslim dosyaları: `FRONTEND_AUDIT.md`, `DESIGN_SYSTEM.md`, `UI_UX_CHANGELOG.md`, `FRONTEND_ARCHITECTURE.md`, `ACCESSIBILITY_REPORT.md`, `PERFORMANCE_REPORT.md`, `SECURITY_REVIEW.md`, `TEST_REPORT.md` (depo düzenini korumak için `docs/ui/` altında).

## 4. Öncelik ve kapsam seçenekleri

- **Seçenek A (önerilen, frontend-only + gerçek veri):** Faz 0-8'in tamamı; backend gerektirenler (file explorer, editör, terminal, tasks, security metrics, persistent notifications, AI cost) yok; sadece API sözleşmeleri dokümante edilir. Mevcut uygulama davranışı bozulmaz.
- **Seçenek B (A + küçük backend desteği):** A'ya ek olarak `GET /api/system/metrics` (gerçek CPU/RAM/uptime), ACL filtreli `GET /api/projects/:id/workspace/files` (read-only dosya ağacı/içerik), `GET /api/projects/:id/effective-permissions?userId=` eklenir. File explorer read-only ve admin overview gerçek metriklerle zenginleşir; terminal/editor yazma yok.
- **Seçenek C (tam kapsam):** Backend'e task API, bildirim deposu, settings, MFA/security events, GitHub App/PR listesi, AI usage/cost ve izole container runtime eklenir. Bu, ayrı bir backend projesidir ve UI/UX fazından çok daha uzundur; runtime izolasyonu olmadan terminal/editor açılmaz.

## 5. Onaydan sonra ilk adım

Onay verdiğinde Faz 0 audit + Faz 1 design system ile başlanır; her fazın sonunda ekran görüntüsü ve test raporu paylaşılır, kırılan bir şey olursa geri alınır. Varsayılan öneri: **Seçenek A**, Ctrl+K = command palette (composer `Alt+K`), sıfır bağımlılık, mevcut ID'lerin korunması.
