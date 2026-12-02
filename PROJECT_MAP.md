# PROJECT_MAP.md — Mapa projektu SnipMark

Tento soubor slouží jako přesná mapa architektury aplikace pro rychlé a úsporné úpravy kódu.

## Struktura souborů

- `/index.html` — Vstupní HTML, české meta tagy a načtení písem (`Plus Jakarta Sans`, `DM Sans`, `JetBrains Mono`).
- `/metadata.json` — Název a popis aplikace pro AI Studio.
- `/public/embed.js` — Samostatný propojovací skript pro vložení do cizích webových aplikací (plovoucí tlačítka Výstřižek a Živá vrstva přímo nad DOMem s výřezem, `Ctrl+C`, stažením JPG a přechodem do izolovaného `<iframe>` editoru přes `postMessage`).
- `/src/main.tsx` — Mountovací bod React aplikace.
- `/src/index.css` — Tailwind CSS v4 konfigurace, fonty, focus styly a mřížka plátna.
- `/src/types.ts` — Sdílené TypeScript typy (`AnnotationTool`, `AnnotationShape` včetně `arrow`, `blur` a bloků `TextBoxBlock`, `CropRect`, `SavedSnip`, `EmbedConfig`).
- `/src/App.tsx` — Hlavní kostra aplikace, přepínání mezi samostatným režimem (Editor / Ukázková aplikace / Napojení) a `?mode=embed` iframe režimem (`postMessage` včetně načtení předaných tvarů), správa lokální historie a toast oznámení.
- `/src/services/annotationRenderer.ts` — Čistý vykreslovací engine pro 2D Canvas: kreslení tvarů (`arrow`, pixelové `blur` / `pixelate` mozaika, `rect`, `highlighter`, `pen`, `textbox` s textem a vloženým obrázkem, `pin`), výpočet bounding boxů, hit-testing (včetně vzdálenosti od úsečky šipky), export s ořezem a generátor výchozího ukázkového snímku.
- `/src/services/captureService.ts` — Snímání DOM prvků přes `modern-screenshot`, nativní snímání obrazovky přes `getDisplayMedia`, kopírování do schránky (včetně `postMessage` fallbacku) a stahování souborů.
- `/src/components/AnnotationEditor.tsx` — Hlavní anotační editor s levou lištou nástrojů (včetně ikony `T` s obrázkem), ořezem, úchyty začátku/hrotu šipky, nastavením síly a typu rozmazání, klávesovými zkratkami, `Ctrl+V` vložením obrázku na plátno i do textového pole, pravým kontextovým menu a pravým inspektorem vrstev a historie.
- `/src/components/TextBoxRichOverlay.tsx` — Blokový editor textového pole (libovolné bloky textu + jeden obrázek), ikona `TextWithImageIcon`, kontextové menu pravého tlačítka myši (`Vložit ze schránky`, `Nahrát`, `Odebrat`), změna velikosti a modální ořez vloženého obrázku.
- `/src/components/LivePageOverlay.tsx` — Živá průhledná vrstva vykreslovaná přímo nad živým DOMem stránky s `backdrop-filter: blur(...)` a zapečením do výsledného PNG.
- `/src/components/DemoSandbox.tsx` — Ukázková webová aplikace (přehled faktur s e-maily a IBANy) pro okamžité vyzkoušení živé vrstvy i zachycení do editoru.
- `/src/components/EmbedConfigurator.tsx` — Konfigurátor propojovacího tlačítka, generátor `<script>` tagu, vlastního tlačítka, promptu pro vibe-coding a živý test `iframe` + `postMessage`.

## Rozcestník změn

| Co potřebuji upravit | Cílový soubor |
| --- | --- |
| Přidat nový tvar anotace nebo vlastnost datového modelu | `/src/types.ts` |
| Změnit vzhled šipky, logiku pixelového rozmazání/mozaiky, ořez nebo hit-testing | `/src/services/annotationRenderer.ts` |
| Upravit snímání obrazovky (`modern-screenshot` / `getDisplayMedia`) nebo kopírování do schránky | `/src/services/captureService.ts` |
| Upravit nástrojovou lištu editoru, úchyty tvarů, zkratky nebo pravý inspektor | `/src/components/AnnotationEditor.tsx` |
| Upravit blokový editor textového pole s obrázkem, kontextové menu, ořez obrázku nebo ikonu `T` s obrázkem | `/src/components/TextBoxRichOverlay.tsx` |
| Upravit živé kreslení a `backdrop-filter` rozmazání přímo nad živým DOMem | `/src/components/LivePageOverlay.tsx` |
| Upravit ukázkovou obrazovku pro testování anotací | `/src/components/DemoSandbox.tsx` |
| Upravit generátor embed kódu, vibe-coding prompt nebo simulaci `<iframe>` | `/src/components/EmbedConfigurator.tsx` |
| Upravit samotný externí skript vkládaný do jiných aplikací | `/public/embed.js` |
| Upravit horní navigaci, `postMessage` protokol pro `?mode=embed` nebo ukládání do `localStorage` | `/src/App.tsx` |
| Upravit globální typografii, barvy nebo pozadí plátna | `/src/index.css`, `/index.html` |
