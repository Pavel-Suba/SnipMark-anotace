# PROJECT_MAP.md — Mapa projektu SnipMark

Tento soubor slouží jako přesná mapa architektury aplikace pro rychlé a úsporné úpravy kódu.

> **Povinné před každou úpravou `src-tauri/` nebo CI workflow:** přečti a dodrž [`/BUILD_RULES.md`](/BUILD_RULES.md) (pravidla proti chybám Rust/Tauri/NSIS buildu na GitHub Actions).

## Struktura souborů

- `/BUILD_RULES.md` — Závazná technická pravidla a před-buildový checklist (Rust `edition 2021` / `E0597`, `windows-sys` features, Tauri v2 API, NSIS UTF-8 bez BOM, TypeScript a GitHub Actions) pro prevenci chyb při buildech na GitHubu.
- `/index.html` — Vstupní HTML, české meta tagy a načtení písem (`Plus Jakarta Sans`, `DM Sans`, `JetBrains Mono`).
- `/metadata.json` — Název a popis aplikace pro AI Studio.
- `/public/embed.js` — Samostatný propojovací skript pro vložení do cizích webových aplikací i spuštění přes bookmarklet (`data-launch`, `data-auto-open`), přetažitelná plovoucí anotační lišta přímo nad DOMem (včetně textu `T`, paprsku se šipkou, změny velikosti, výřezu oblasti, `Ctrl+C`, uložení PNG/JPG) a přechodu do izolovaného `<iframe>` editoru přes `postMessage`.
- `/src/main.tsx` — Mountovací bod React aplikace.
- `/src/index.css` — Tailwind CSS v4 konfigurace, fonty, focus styly a mřížka plátna.
- `/src/types.ts` — Sdílené TypeScript typy (`AnnotationTool`, `AnnotationShape` včetně `arrow`, `blur` a bloků `TextBoxBlock`, `CropRect`, `SavedSnip`, `EmbedLaunchMode`, `EmbedConfig` a typy nahrávání a editace videa: `VideoFpsPreset` 6/15/30/60, `VideoRecordingSettings`, `VideoBlurRegion`, `RecordedVideoSession`, `DesktopVideoStatus`).
- `/src/App.tsx` — Hlavní kostra aplikace, přepínání mezi samostatným režimem (Editor snímků / Video studio / Ukázková aplikace / Napojení) a `?mode=embed` iframe režimem, desktopové podokna (`capture-overlay`, `capture-action`, `capture-scroll`, `capture-video-hud`, `capture-video-fx`), správa lokální historie, video záznamů (včetně fallback vyzvednutí `takePendingDesktopVideo` a hlášení chyb) a toast oznámení.
- `/src/services/annotationRenderer.ts` — Čistý vykreslovací engine pro 2D Canvas: kreslení tvarů (`arrow`, pixelové `blur` / `pixelate` mozaika, `rect`, `highlighter`, `pen`, `textbox` s textem a vloženým obrázkem, `pin`), výpočet bounding boxů, hit-testing (včetně vzdálenosti od úsečky šipky), export s ořezem a generátor výchozího ukázkového snímku.
- `/src/services/captureService.ts` — Snímání DOM prvků přes `modern-screenshot`, nativní snímání obrazovky přes `getDisplayMedia`, Tauri overlay IPC, kopírování do schránky (včetně `postMessage` fallbacku) a stahování souborů.
- `/src/services/gifEncoder.ts` — Čistě klientský offline kodér animovaného GIF89a (LZW + adaptivní 256barevná paleta s 15bitovou LUT tabulkou) pro export videí do GIFu bez externích závislostí.
- `/src/services/videoService.ts` — Webový záznamník obrazovky (`WebVideoRecorder`: 6/15/30/60 fps, směšování mikrofonu a systémového zvuku, webkamera v rohu PiP, zvýraznění kliknutí myší, štítky kláves, dočasné živé anotace, pauza/pokračování, odpočet), renderer statického rozmazání videa (`applyVideoBlurRegions`), extrakce snímku do editoru, webový export (MP4/WebM/GIF) a Tauri IPC pro desktopové video.
- `/src/services/updaterService.ts` — Služba pro komunikaci s Rust Tauri aktualizátorem (zjištění verze, kontrola aktualizací, stažení s průběhem a instalace s restartem).
- `/src/components/AnnotationEditor.tsx` — Hlavní anotační editor s levou lištou nástrojů (včetně ikony `T` s obrázkem), tlačítkem `Video` vedle `Nový`, ořezem, úchyty začátku/hrotu šipky, nastavením síly a typu rozmazání, oddělenou tloušťkou zvýrazňovače, předvolbami s ručním posuvníkem, klávesovými zkratkami, `Ctrl+V` vložením obrázku na plátno i do textového pole, pravým kontextovým menu a pravým inspektorem vrstev a historie.
- `/src/components/VideoEditor.tsx` — Video studio po pořízení záznamu: přehrávání, interaktivní časová osa s ořezem začátku a konce (`Trim`), kreslení a úprava statických rozmazaných oblastí citlivých údajů (Rozostření/Mozaika s volitelným časovým rozpětím), ztlumení zvuku, vytažení aktuálního snímku do anotačního editoru SnipMark a export do MP4 / WebM / animovaného GIFu.
- `/src/components/VideoRecordingDialog.tsx` — Modální dialog nastavení nahrávání videa (předvolby 6 / 15 / 30 / 60 fps, zvuk, odpočet, zvýraznění kliknutí a kláves, webkamera PiP, živé kreslení) a plovoucí ovládací lišta `WebRecordingFloatingHud` pro webové nahrávání s dočasným kreslením.
- `/src/components/CompactPresetSlider.tsx` — Sdílený kompaktní ovládací prvek s 2–3 předvolbami a rozbalovacím ručním posuvníkem (světlé i tmavé téma, živý náhled tloušťky/rozmazání/písma).
- `/src/components/TextBoxRichOverlay.tsx` — Blokový editor textového pole (libovolné bloky textu + jeden obrázek), diktování hlasem (nepřetržité Web Speech API `cs-CZ`), ikona `TextWithImageIcon`, kontextové menu pravého tlačítka myši (`Vložit ze schránky`, `Nahrát`, `Odebrat`), změna velikosti a modální ořez vloženého obrázku.
- `/src/components/LivePageOverlay.tsx` — Živá průhledná anotační vrstva přímo nad DOMem stránky s přetažitelnou lištou, nástrojem Text (`T`), výřezem oblasti, úpravou velikosti, paprskem se šipkou, `backdrop-filter: blur(...)`, `Ctrl+C` kopírováním, uložením PNG/JPG i otevřením v editoru.
- `/src/components/DemoSandbox.tsx` — Ukázková webová aplikace (přehled faktur s e-maily a IBANy) pro okamžité vyzkoušení živé vrstvy i zachycení do editoru.
- `/src/components/EmbedConfigurator.tsx` — Konfigurátor propojovacího tlačítka a režimu spuštění (`live` / `editor` / `both`), generátor `<script>` tagu, bookmarkletu pro cizí weby, vlastního tlačítka, promptu pro vibe-coding a živý test plovoucí lišty i `iframe` + `postMessage`.
- `/src/components/DesktopCaptureOverlay.tsx` — Celoobrazovkový zamrzlý náhled pro desktopovou Tauri verzi (otevírá se současně na všech připojených monitorech) s přímým výběrem oblasti myší, plovoucí horní lištou (Oblast / Celý monitor / Okno aplikace / přepínač monitorů), vyhledávatelným seznamem oken, přepínačem **Rolující snímek** a přepínačem **Video** (včetně rychlé lišty 6/15/30/60 fps a zvuku).
- `/src/components/DesktopCaptureActionPopup.tsx` — Kompaktní bezrámečkové akční okno po pořízení desktopového výstřižku s náhledem, případnou poznámkou o limitu/krocích a třemi tlačítky s ikonami (`Kopírovat`, `Editovat`, `Uložit`) a klávesovými zkratkami (`C`, `E`/`Enter`, `S`, `Esc`).
- `/src/components/DesktopScrollCaptureHud.tsx` — Plovoucí bezrámečkové kontrolní okno (`?mode=capture-scroll`) pro živý průběh rolujícího snímání okna (aktuální rozměry, počet kroků, průběh k limitu, okamžité dokončení/zrušení) a rozhodovací stav při dosažení bezpečnostní pojistky 15 000 px (`Ukončit a použít`, `Pokračovat (+15k)`, `Zrušit`).
- `/src/components/DesktopVideoHud.tsx` — Plovoucí bezrámečková lišta pro desktopové nahrávání videa (`?mode=capture-video-hud`), automaticky skrytá ze záznamu (`WDA_EXCLUDEFROMCAPTURE`): odpočet, časovač, velikost souboru, chybový stav, Pauza/Pokračovat, přepínač Živé kreslení, mikrofon, Stop a Zrušit.
- `/src/components/DesktopVideoFxOverlay.tsx` — Celoobrazovková průhledná kliknutím průchozí FX vrstva (`?mode=capture-video-fx`) pro desktopové video: vykresluje pulzující kruhy při kliknutí myší, štítky stisknutých kláves, bublinu webkamery PiP a živé vybledávající kreslení.
- `/src/components/UpdateDialog.tsx` — Modální dialog aktualizací SnipMark pro všechny stavy (`checking`, `up-to-date`, `available`, `downloading` s průběhem, `installing`, `unconfigured`, `error`).
- `/src-tauri/tauri.conf.json` — Konfigurace Tauri v2 desktopové aplikace pro Windows (`NSIS` instalátor v režimu `currentUser` do `AppData\Local\Programs\SnipMark`, bez admin práv, čeština + angličtina přes `customLanguageFiles`).
- `/src-tauri/windows/Czech.nsh` — Kompletní český jazykový soubor (UTF-8 bez BOM — Tauri bundler přidá BOM automaticky) pro všechny vlastní texty Tauri v2 NSIS instalátoru a odinstalátoru.
- `/src-tauri/Cargo.toml` — Rust závislosti pro desktopové jádro (`tauri`, `tauri-plugin-global-shortcut`, `tauri-plugin-updater`, `xcap`, `image`, `base64`, `arboard`, `rfd`, na Windows `windows-sys`).
- `/src-tauri/build.rs` — Build skript Tauri pro vložení manifestu a ikon při kompilaci.
- `/src-tauri/src/main.rs` — Windows vstupní bod bez konzolového okna (`windows_subsystem = "windows"`).
- `/src-tauri/src/lib.rs` — Rust backend pro vícemonitorové zamrzlé snímání (`xcap::Monitor` + `xcap::Window`), ořez oblasti, řízení rolujícího snímání, řízení nativního nahrávání a exportu videa, akční okno (`arboard` schránka / `rfd` uložení na disk / otevření editoru), tray ikonu, globální zkratky `Ctrl+Shift+S` (výstřižek) a `Ctrl+Shift+R` (video) a samo-aktualizaci (`tauri-plugin-updater`).
- `/src-tauri/src/scroll_capture.rs` — Rust engine pro rolující snímání okna na Windows (Win32 aktivace okna, odesílání kolečka myši `SendInput`, globální `Esc`, detekce pevných hlaviček/patiček a ignorování posuvníku, překryvové slepování řádků a vícevrstvá bezpečnostní pojistka 15 000 px / tvrdý strop 45 000 px).
- `/src-tauri/src/video_capture.rs` — Nativní Windows Rust engine pro nahrávání a export videa: vyhledání a cache přibaleného `ffmpeg.exe` i DirectShow zvukových zařízení, okamžitý start bez blokujících sond, nativní 1px Win32 přerušovaný rámeček ze 4 nepřekrývajících se lišt vně snímané oblasti (`WS_POPUP | WS_EX_LAYERED` + `WDA_EXCLUDEFROMCAPTURE`, červený / při pauze ztlumený oranžový, bez brzdění DWM/GDI), záznam oblasti/okna/monitoru na primárních i sekundárních monitorech (`ddagrab` s `output_fmt=bgra` + automatický fallback na `gdigrab`, vícevláknový `fast_bilinear`, `libx264 -preset ultrafast -tune zerolatency`, fragmentované MP4 + rychlý `+faststart` remux po Stop), sledování `stderr` a pádů procesu, zaručené doručení videa do editoru (`take_pending_video_ready`), bezeztrátová pauza/pokračování spojením segmentů, vyloučení HUD ze záznamu (`set_content_protected`), průhledná FX vrstva s globálním Win32 sledováním kliknutí a kláves, lokální HTTP byte-range media server pro přehrávání a nativní FFmpeg export (ořez, trvalé Gaussian/Pixelate rozmazání, MP4/WebM/2-pass GIF).
- `/src-tauri/capabilities/default.json` — Tauri v2 oprávnění hlavního okna, všech overlay oken (`capture-*`), globálních zkratek a aktualizátoru (`updater:default`).
- `/src-tauri/app-icon.png` — Zdrojová 512×512 PNG ikona aplikace SnipMark pro automatické vygenerování `.ico` a PNG ikon v Tauri.
- `/.github/workflows/build-windows.yml` — GitHub Actions workflow pro automatické sestavení Windows `.exe` instalátoru (`SnipMark_*_x64-setup.exe`), přibalení `ffmpeg.exe` do zdrojů aplikace, podepisování a publikaci `latest.json` na GitHub Release.

## Rozcestník změn

| Co potřebuji upravit | Cílový soubor |
| --- | --- |
| Přidat nový tvar anotace, předvolbu FPS nebo datový model videa | `/src/types.ts` |
| Změnit vzhled šipky, logiku pixelového rozmazání/mozaiky, ořez nebo hit-testing | `/src/services/annotationRenderer.ts` |
| Upravit snímání obrazovky (`modern-screenshot` / `getDisplayMedia`) nebo kopírování do schránky | `/src/services/captureService.ts` |
| Upravit webový záznamník videa, směšování zvuku, efekty nebo webový export MP4/WebM/GIF | `/src/services/videoService.ts`, `/src/services/gifEncoder.ts` |
| Upravit video editor (ořez/trim, statické rozmazání citlivých dat, extrakce snímku, export) | `/src/components/VideoEditor.tsx` |
| Upravit dialog nastavení nahrávání videa (6/15/30/60 fps, zvuk, efekty) nebo webový plovoucí HUD | `/src/components/VideoRecordingDialog.tsx` |
| Upravit desktopový plovoucí HUD nebo průhlednou FX vrstvu (kliknutí, klávesy, webkamera, živé kreslení) | `/src/components/DesktopVideoHud.tsx`, `/src/components/DesktopVideoFxOverlay.tsx` |
| Upravit nativní Windows nahrávání videa, 1px Win32 rámeček snímané oblasti (mimo video), FFmpeg export, globální sledování kliknutí/kláves nebo media server | `/src-tauri/src/video_capture.rs`, `/src-tauri/src/lib.rs` |
| Upravit nástrojovou lištu editoru, úchyty tvarů, zkratky nebo pravý inspektor | `/src/components/AnnotationEditor.tsx` |
| Upravit předvolby a rozbalovací ruční posuvník tloušťky, rozmazání nebo písma | `/src/components/CompactPresetSlider.tsx` |
| Upravit blokový editor textového pole s obrázkem, diktování hlasem, kontextové menu, ořez obrázku nebo ikonu `T` s obrázkem | `/src/components/TextBoxRichOverlay.tsx` |
| Upravit živé kreslení, přetažení lišty, výřez a `backdrop-filter` rozmazání přímo nad živým DOMem | `/src/components/LivePageOverlay.tsx` |
| Upravit ukázkovou obrazovku pro testování anotací | `/src/components/DemoSandbox.tsx` |
| Upravit generátor embed kódu, bookmarkletu, režim spuštění, vibe-coding prompt nebo simulaci `<iframe>` | `/src/components/EmbedConfigurator.tsx` |
| Upravit samotný externí skript vkládaný do jiných aplikací | `/public/embed.js` |
| Upravit horní navigaci, přepínání Editor/Video studio, `postMessage` protokol nebo ukládání do `localStorage` | `/src/App.tsx` |
| Upravit globální typografii, barvy nebo pozadí plátna | `/src/index.css`, `/index.html` |
| Upravit konfiguraci Windows `.exe` instalátoru, název, verzi nebo `currentUser` režim | `/src-tauri/tauri.conf.json`, `/src-tauri/Cargo.toml` |
| Upravit vícemonitorové zamrzlé snímání, výběr oblasti/monitoru/okna, video přepínač, tray ikonu nebo `Ctrl+Shift+S`/`R` | `/src-tauri/src/lib.rs`, `/src/components/DesktopCaptureOverlay.tsx`, `/src/services/captureService.ts` |
| Upravit rolující snímání okna, detekci pevných lišt, slepování, pojistku 15 000 px / 45 000 px nebo plovoucí HUD | `/src-tauri/src/scroll_capture.rs`, `/src/components/DesktopScrollCaptureHud.tsx`, `/src/components/DesktopCaptureOverlay.tsx`, `/src-tauri/src/lib.rs`, `/src/services/captureService.ts` |
| Upravit malé po-snímkové okno (`Kopírovat`, `Editovat`, `Uložit`), schránku nebo dialog uložení | `/src/components/DesktopCaptureActionPopup.tsx`, `/src-tauri/src/lib.rs` |
| Upravit automatické sestavení `.exe` instalátoru a přibalení `ffmpeg.exe` na GitHubu | `/.github/workflows/build-windows.yml` |
| Upravit kontrolu aktualizací, průběh stahování, restart nebo dialog aktualizací | `/src/services/updaterService.ts`, `/src/components/UpdateDialog.tsx`, `/src-tauri/src/lib.rs`, `/src/App.tsx` |
| Upravit české texty Windows NSIS instalátoru a odinstalátoru | `/src-tauri/windows/Czech.nsh`, `/src-tauri/tauri.conf.json` |
| Zkontrolovat pravidla pro bezchybný GitHub Windows build (Rust/Tauri/NSIS/CI) | `/BUILD_RULES.md` |

## Pravidlo pro vydání nové verze (Auto-update)

Při přípravě nové verze desktopové aplikace pro vydání na GitHub Releases **vždy zvednout číslo verze shodně v obou souborech** (např. z `1.1.0` na `1.2.0`):
- `/src-tauri/tauri.conf.json` → `"version": "X.Y.Z"`
- `/src-tauri/Cargo.toml` → `version = "X.Y.Z"`

*(Bez zvýšení verze v obou souborech nainstalovaná aplikace nepozná, že existuje novější vydání.)*
