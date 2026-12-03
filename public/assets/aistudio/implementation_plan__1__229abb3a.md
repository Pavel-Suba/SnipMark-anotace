# Integrace SnipMark a záložka Anotace v Nastavení

Propojení vestavěného anotačního nástroje SnipMark s projektem **QP Kontrola Příjmu** tak, aby přihlášení uživatelé mohli jedním kliknutím na tlačítko **„Uložit do aplikace“** uložit pořízený printscreen společně s odkazem na zdrojovou stránku do sdíleného projektového úložiště a spravovat jej v nové záložce **Nastavení → Anotace**.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Doporučené pořadí postupu**: Ano — upravte **nejprve aplikaci SnipMark** podle pevně daného komunikačního kontraktu níže a poté schvalte tento plán (*Proceed*). Jakmile následně nasadíme přijímací můstek a záložku *Anotace* v **QP Kontrole Příjmu**, bude obousměrné ukládání fungovat ihned napoprvé.

- **Potvrzený způsob uložení**: Okamžité uložení na **jedno kliknutí** přímo z přihlášené relace uživatele v prohlížeči přes klientský JS můstek (`CustomEvent` + `window.postMessage`) do Firebase Cloud Storage a Firestore — bez nutnosti opisovat API klíče nebo se znovu přihlašovat.
- **Potvrzený přístup do záložky Anotace**: Sekce **Nastavení → Anotace** je dostupná **všem aktivním přihlášeným uživatelům** (Referentka, QP, Administrátor); ostatní položky Nastavení zůstávají vyhrazeny Administrátorům.
- **Potvrzený obsah záložky**: Přehledná galerie s náhledem snímku, klikacím odkazem na stránku pořízení, editovatelnou poznámkou a přepínatelným stavem vyřešení (*Otevřené* / *Vyřešeno*).
- **Potvrzené chování univerzálního SnipMarku**: Tlačítko **„Uložit do aplikace“** se ve SnipMarku zobrazuje **výhradně tehdy**, pokud hostitelská aplikace předá zapnutou konfiguraci napojení; na jiných webech zůstává skryté.
- **Pevný kontrakt SnipMark ↔ Hostitelská aplikace**:
  - Hostitel zapíná funkci atributy `data-save="true"` a volitelně `data-save-label="Uložit do aplikace"` na skriptu `embed.js` (případně přes `window.SnipMarkConfig`).
  - Po kliknutí na tlačítko odešle SnipMark na `window` událost `snipmark:save` (`CustomEvent` i `postMessage`) s daty `{ requestId, imageDataUrl, mimeType, width, height, pageUrl, pageTitle, note, capturedAt }`.
  - Hostitelská aplikace snímek uloží a vrátí `snipmark:save-result` (`{ requestId, ok, error }`), načež SnipMark zobrazí potvrzení *„Uloženo do aplikace“* nebo chybu bez smazání rozpracovaného snímku.

---

## 1. Přehled a hlavní koncept

- **Co systém dělá**: Rozšiřuje stávající integraci plovoucí lišty SnipMark o obousměrný komunikační kanál. Po kliknutí na *„Uložit do aplikace“* ve SnipMarku převezme naše aplikace vyexportovaný obrázek (`PNG`/`WebP`) spolu s přesnou URL adresou a názvem aktuální sekce, uloží obrázek do sdíleného úložiště Firebase Cloud Storage a metadata zapíše do Firestore.
- **Cílová skupina**: Všichni aktivní členové týmu (Referentka, QP, Administrátor) při nahlašování UI připomínek, vizuálních nesrovnalostí na dokladech nebo při interním testování.
- **Hlavní přínos**: Odpadá ruční ukládání obrázků na plochu a jejich přeposílání e-mailem — anotovaný snímek i přesný kontext stránky jsou okamžitě dostupné celému týmu na jednom místě.

---

## 2. Uživatelská zkušenost a vizuální návrh

### Průchod uživatele (User Flow)

1. **Pořízení anotace na libovolné obrazovce**:
   - Uživatel pracuje kdekoli v aplikaci (např. na *Kontrole příjmu* nebo v *Historii kontrol*), spustí SnipMark (`Alt+S` nebo plovoucí tlačítko), vyznačí oblast/anotaci a klikne jednou na **„Uložit do aplikace“**.
   - Aplikace snímek okamžitě uloží pod přihlášeným účtem, připojí aktuální URL (`window.location.href`) a název aktivní záložky (např. `Kontrola příjmu`), a zobrazí nevtíravou potvrzovací lištu (toast) s odkazem **„Otevřít v Anotacích“** a možností ihned doplnit poznámku.
2. **Práce se záložkou Nastavení → Anotace**:
   - V levém postranním panelu (šířka `248 px`) uvidí každý přihlášený uživatel rozbalovací sekci **Nastavení** s položkou **Anotace** (Administrátor nadále uvidí všech 5 položek Nastavení, ostatní role pouze *Anotace*).
   - **Prázdný stav (Empty State)**: Čisté vysvětlení, jak pořídit první snímek přes SnipMark (`Alt+S`) nebo jej vložit ze schránky (`Ctrl+V`) či nahrát ze souboru, s primárním tlačítkem pro vložení/nahrání snímku.
   - **Naplněný stav (Galerie)**:
     - **Horní lišta nástrojů**: Segmentový filtr stavu (`Vše` / `Otevřené` / `Vyřešené`) s tabulárními počty (`tabular-nums`), živé vyhledávání (podle poznámky, URL odkazu, názvu sekce či autora), tlačítko pro ruční nahrání / vložení (`Ctrl+V`) a tlačítko **„Napojení SnipMarku“** (otevře kompaktní přehled protokolu a jednoklikové zkopírování promptu pro aktualizaci nástroje SnipMark).
     - **Mřížka karet (2–3 sloupce na desktopu 1440 px)**: Ploché bílé karty s jemným `1px` okrajem (`border-slate-200`, bez vnořených karet a bez barevných kapsulí/pill odznaků). Každá karta obsahuje:
       - Náhled snímku (`16:9`, kliknutím se otevře detailní lightbox s možností zvětšení a stažení).
       - Jednořádková textová metadata s typografickými oddělovači (`Autor · Datum a čas` s `tabular-nums`) a textovým stavem s ikonou (*Otevřené* v jantarovém akcentu `#D97706` nebo *Vyřešeno* v zeleném akcentu `#16A34A`).
       - Klikací **odkaz na stránku pořízení** (zkrácená čitelná cesta + otevření v novém okně nebo přepnutí na příslušnou záložku).
       - Čitelná a přímo na místě **editovatelná poznámka** + volitelná poznámka k vyřešení.
       - Akční tlačítka: *Zvětšit*, *Označit jako vyřešené / Znovu otevřít*, *Upravit poznámku*, *Stáhnout*, *Smazat* (pro autora nebo Administrátora).

### Vizuální identita a typografická pravidla

- **Barevný systém (60-30-10)**: Neutrální světlé plátno (`#F8FAFC`), strukturální plochy (`#FFFFFF` s `1px` ohraničením `slate-200`), primární akcent (`#0F4C81`), sémantické stavy vždy kombinující barvu i explicitní text + ikonu (`#D97706` pro otevřené, `#16A34A` pro vyřešené, `#DC2626` pro chyby).
- **Typografie**: Zachování stávajícího typografického páru aplikace (`Plus Jakarta Sans` pro nadpisy/navigaci, `Public Sans` pro obsah a karty, `JetBrains Mono` s `tabular-nums` pro časová razítka, počty a URL cesty).
- **Čistota UI**: Žádné dekorativní pulzující tečky, žádné zakulacené pill štítky pro statická metadata, jednoúrovňová hloubka karet a plynulé mikrointerakce do `200 ms`.

---

## 3. Klíčová produktová rozhodnutí a kompromisy

- **Rozhodnutí 1: Klientský JS můstek (`CustomEvent` + `postMessage`) místo serverového webhooku s API klíči**
  - *Zvolený přístup*: Hostitelská aplikace zapne ukládání atributy na skriptu SnipMarku (např. `data-save="true"` a `data-save-label="Uložit do aplikace"`) a naslouchá události uložení v prohlížeči. Po zachycení obrázku využije stávající ověřenou Firebase relaci přihlášeného uživatele.
  - *Proč*: Uživatel nemusí nikam zadávat žádné tokeny ani API klíče, identita autora (`uid`, `email`, `jméno`) je kryptograficky ověřená přes Firebase Auth a celý přenos proběhne na 1 kliknutí.
  - *Zvážené alternativy*: Serverový webhook (`POST /api/annotations`) by vyžadoval generování a ukládání sdílených tajných klíčů do `embed.js` atributů a složitější mapování autora mimo prohlížeč.

- **Rozhodnutí 2: Uložení obrázků v Firebase Cloud Storage + metadata ve Firestore**
  - *Zvolený přístup*: Samotný obrázek (`PNG`/`WebP`, limit `10 MB`) se nahrává do Firebase Cloud Storage (`/annotations/{ownerUid}/{annotationId}/screenshot.png`) a do kolekce Firestore `/annotations/{annotationId}` se ukládají pouze lehká metadata (autor, URL, název stránky, poznámka, stav, cesta v Storage, rozměry).
  - *Proč*: Firestore dokumenty mají limit `1 MB` a ukládání obrázků přímo do databáze by rychle vyčerpalo kvóty i výkon při načítání galerie. Cloud Storage je navíc v projektu již aktivní pro PDF archivaci a sdílí stejnou firemní doménovou ochranu.
  - *Zvážené alternativy*: Ukládání Base64 řetězců do Firestore chunků by zbytečně zatěžovalo čtecí/zápisové kvóty databáze.

- **Rozhodnutí 3: Univerzálnost SnipMarku řízená opt-in konfigurací**
  - *Zvolený přístup*: SnipMark zobrazuje tlačítko *„Uložit do aplikace“* pouze tehdy, když hostitelská aplikace deklaruje podporu ukládání (atribut `data-save="true"` nebo registrovaný `onSave` handler / handshake). Po kliknutí odešle payload a počká na potvrzení od hostitele (s bezpečným timeoutem).
  - *Proč*: Na jakékoli jiné aplikaci bez podpory ukládání zůstává SnipMark zcela čistý, bez nefunkčních tlačítek a bez síťových chyb.

---

## 4. Technická architektura a datová strategie

### Systémové schéma toku dat

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Prohlížeč uživatele (přihlášen přes Firebase Auth)                      │
│                                                                         │
│  ┌──────────────────────────┐      CustomEvent / postMessage            │
│  │ SnipMark (embed.js)      │ ────────────────────────────────────────► │
│  │ • Zobrazí "Uložit do     │   { imageDataUrl, pageUrl, pageTitle }    │
│  │   aplikace" jen pokud    │ ◄──────────────────────────────────────── │
│  │   data-save="true"       │   ACK { ok: true, id } / error            │
│  └──────────────────────────┘                                           │
│               │                                                         │
│               ▼                                                         │
│  ┌──────────────────────────┐      ┌─────────────────────────────────┐  │
│  │ Globální SnipMark Bridge │ ───► │ Toast + tlačítko "Otevřít v     │  │
│  │ (v root layoutu aplikace)│      │ Anotacích" / doplnit poznámku   │  │
│  └──────────────────────────┘      └─────────────────────────────────┘  │
│               │                                                         │
│               ├──────────────────────────┐                              │
│               ▼                          ▼                              │
│  ┌──────────────────────────┐  ┌─────────────────────────────────────┐  │
│  │ Cloud Storage            │  │ Firestore                           │  │
│  │ /annotations/{uid}/      │  │ /annotations/{annotationId}         │  │
│  │   {annotationId}/...png  │  │ (metadata, URL, poznámka, stav)     │  │
│  └──────────────────────────┘  └─────────────────────────────────────┘  │
│                                              ▲                          │
│                                              │ živý odběr (onSnapshot)  │
│  ┌───────────────────────────────────────────┴───────────────────────┐  │
│  │ Záložka Nastavení → Anotace (přístupná všem aktivním uživatelům)  │  │
│  │ • Galerie s filtry (Vše / Otevřené / Vyřešené) a vyhledáváním     │  │
│  │ • Detail / Lightbox, úprava poznámky, změna stavu, stažení,       │  │
│  │   vložení přes Ctrl+V a návod/prompt pro projekt SnipMark         │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

### Datový model a bezpečnostní pravidla

1. **Entita Anotace (Firestore `/annotations/{annotationId}`)**:
   - `annotationId` (`ann_...`, regex `^[a-zA-Z0-9_\-]+$`), `createdByUid`, `createdByEmail`, `createdByName`
   - `pageUrl` (string do 1000 znaků — plný odkaz na stránku pořízení), `pageTitle` (string do 200 znaků — název sekce/stránky)
   - `note` (string do 2000 znaků — poznámka uživatele), `status` (`'open' | 'resolved'`)
   - `resolutionNote` (volitelná poznámka k vyřešení do 2000 znaků), `resolvedByUid`, `resolvedByName`, `resolvedByEmail`, `resolvedAt`
   - `imageStoragePath` (`annotations/{uid}/{annotationId}/{fileName}`), `mimeType` (`image/png | image/jpeg | image/webp`), `sizeBytes`, `width`, `height`
   - `createdAt`, `updatedAt` (striktně ověřované pomocí `request.time`)
2. **Bezpečnostní pravidla (Firestore + Storage + Blueprint)**:
   - Aktualizace datového schématu v blueprintu aplikace.
   - Pravidla Firestore pro `/annotations/{annotationId}`: čtení a zakládání povoleno všem ověřeným aktivním členům týmu (`isActiveMemberForRead()` / `isActiveUser()`), aktualizace rozdělena na akční větve (úprava poznámky autorem či Administrátorem; změna stavu vyřešení aktivním členem týmu), mazání autorem nebo Administrátorem.
   - Pravidla Cloud Storage pro `/annotations/{ownerUid}/{annotationId}/{fileName}`: čtení a zápis obrázků (`image/png`, `image/jpeg`, `image/webp` do `10 MB`) pro ověřené firemní uživatele (`@cencora.cz` / `@alliance-healthcare.cz`), mazání vlastníkem nebo Administrátorem.
   - Ověření pravidel přes ESLint (`@firebase/eslint-plugin-security-rules`) a následné nasazení aktualizovaných pravidel.
3. **Provozní režimy**:
   - V **Trvalém režimu Firebase** se snímky ukládají do Cloud Storage + Firestore (s ochranou bezpečnostních limitů zápisu a srozumitelným hlášením při případném chybějícím oprávnění nebo CORS na bucketu).
   - V **Lokálním režimu** se anotace ukládají do paměti aktuální relace, aby bylo možné funkcionalitu bez omezení otestovat i offline/lokálně.

### Mapování interaktivních stavů

- **Příjem snímku ze SnipMarku**: Globální posluchač naslouchá na `window` (`CustomEvent('snipmark:save')`, `window.postMessage` ze SnipMark původu, i registrovaný globální handler) -> validuje formát obrázku (`dataUrl` / `Blob`) -> nahraje obrázek do Storage a založí záznam ve Firestore -> vrátí SnipMarku potvrzení úspěchu a zobrazí v aplikaci toast s přechodem do záložky *Anotace*.
- **Správa v galerii Anotace**: Živý odběr seznamu anotací -> filtrace podle stavu a hledaného textu -> otevření lightbox náhledu -> inline editace poznámky s uložením -> přepnutí stavu *Otevřené* / *Vyřešeno* (s volitelnou poznámkou řešení) -> bezpečné potvrzené smazání záznamu i souboru v Storage.
- **Ruční vložení / záloha**: Podpora `Ctrl+V` (vložení obrázku ze schránky) a výběru souboru přímo na záložce Anotace s automatickým vyplněním aktuální URL stránky.
