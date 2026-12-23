# BUILD_RULES.md — Pravidla pro bezchybný GitHub Windows build (SnipMark)

Tento dokument definuje závazná technická pravidla pro všechny úpravy kódu v projektu **SnipMark**, aby sestavení Windows `.exe` instalátoru na GitHub Actions (`windows-latest`) procházelo napoprvé bez kompilačních a bundler chyb.

> **Proč chyby vznikají až na GitHubu?**
> Vývojové prostředí AI Studio běží na Linuxu a automaticky kontroluje pouze frontend (`tsc --noEmit` + `vite build`). Rust backend (`src-tauri/src/*.rs`), Win32 API (`windows-sys`) a Windows NSIS bundler se kompilují až na GitHub Actions (`windows-latest`, Rust stable, edition 2021). Každá úprava v `src-tauri/` proto **musí** projít ruční kontrolou podle pravidel níže ještě před dokončením úkolu.

---

## 1. Rust backend (`src-tauri/src/*.rs`, `edition = "2021"`)

### 1.1 Borrow-checker a pořadí uvolnění `MutexGuard` (prevence `E0597`)
V Rustu 2021 nesmí blok obsahující lokální `let state = app.state::<...>();` končit výrazem `if let Ok(...) = state.field.lock() { ... }` **bez středníku na konci**. Bez středníku žije dočasný `Result<MutexGuard<...>>` déle než `state` a kompilátor vyhodí `E0597: state does not live long enough`.

- **ŠPATNĚ (způsobí `E0597`):**
  ```rust
  {
      let state = app.state::<AppVideoState>();
      if let Ok(mut guard) = state.active.lock() {
          *guard = None;
      } // <- CHYBA: chybí středník!
  }
  ```
- **SPRÁVNĚ:**
  ```rust
  {
      let state = app.state::<AppVideoState>();
      if let Ok(mut guard) = state.active.lock() {
          *guard = None;
      }; // <- STŘEDNÍK uvolní MutexGuard před koncem bloku
  }
  ```
- Pokud z bloku vracíš hodnotu, ulož ji do vlastní proměnné, ukonči `lock()` středníkem a vrať proměnnou:
  ```rust
  let result = {
      let state = app.state::<AppVideoState>();
      let val = state.active.lock().ok().and_then(|g| g.clone());
      val
  };
  ```
- **Nikdy** nedrž `MutexGuard` přes `.await`, přes volání `app.emit(...)`, vytváření/zavírání oken nebo přes blokující I/O (hrozí deadlock nebo `Send` chyba).

### 1.2 Windows-only kód a `windows-sys` features
- Veškerý Win32 kód (`windows_sys::...`, `std::os::windows::...`, `CommandExt::creation_flags`, `CREATE_NO_WINDOW`) **musí** být pod `#[cfg(windows)]`.
- Každá funkce volaná z běžného kódu musí mít i protějšek `#[cfg(not(windows))]` (alespoň bezpečný stub vracející `Err(...)` nebo výchozí hodnotu).
- Používej **pouze** moduly `windows-sys`, které jsou reálně povolené v `/src-tauri/Cargo.toml`:
  - `Win32_Foundation`
  - `Win32_UI_WindowsAndMessaging`
  - `Win32_UI_Input_KeyboardAndMouse`
  - Pokud potřebuješ jinou Win32 funkci (např. GDI, DirectShow, Shell, System), **musíš** nejprve přidat odpovídající feature do `[target.'cfg(windows)'.dependencies]` v `/src-tauri/Cargo.toml`.

### 1.3 Přesné verze crate API v `/src-tauri/Cargo.toml`
Nikdy nehádej signatury z jiných verzí knihoven — drž se přesně verzí v projektu:
- **`tauri = "2"`** (features: `tray-icon`, `image-png`):
  - Importuj `use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};`.
  - Pro skrytí okna ze záznamu na Windows používej `window.set_content_protected(true)` a pro průchozí kliknutí `window.set_ignore_cursor_events(true)`.
- **`xcap = "0.10"`**:
  - Metody jako `x()`, `y()`, `width()`, `height()`, `title()`, `app_name()`, `is_minimized()`, `is_primary()`, `capture_image()` vracejí `Result<T, XCapError>` — **vždy** ošetři přes `?`, `unwrap_or(...)` nebo `ok()`.
- **`image = "0.25"`** (pouze `default-features = false, features = ["png", "jpeg"]`):
  - Nepoužívej jiné formáty (např. WebP, GIF z crate `image`) bez přidání feature do `Cargo.toml`.
- **`base64 = "0.22"`**:
  - Vždy importuj `use base64::Engine;` a volej `base64::engine::general_purpose::STANDARD.encode(...)`.
- **`arboard = "3"`**, **`rfd = "0.15"`**, **`serde = "1"`**, **`serde_json = "1"`**.

### 1.4 Tauri příkazy (`#[tauri::command]`), typy a registrace
- Každý nový `#[tauri::command]` v libovolném modulu **musí** být ihned přidán do `tauri::generate_handler![...]` v `/src-tauri/src/lib.rs`.
- Struktury sdílené s TypeScriptem musí mít `#[derive(Debug, Clone, Serialize, Deserialize)]` a `#[serde(rename_all = "camelCase")]`, aby přesně seděly na typy v `/src/types.ts`.
- Při volání `invoke('nazev_prikazu', { camelCaseParam })` z TS musí mít parametr v Rustu přesný `snake_case` ekvivalent (`camel_case_param`).
- Nový typ okna (pokud má `label` jiný než `main` nebo `capture-*`) se musí povolit v `/src-tauri/capabilities/default.json`.

### 1.5 Nulové varování a čistota typů
- Nepřidávej `mut` k proměnným ani closure, které se nemění (předchází `unused_mut`).
- Odstraň nepoužívané `use` importy a proměnné (nebo je prefixuj `_`).
- Každé vlákno (`std::thread::spawn`) musí dostat pouze vlastněné `Send + 'static` typy (`AppHandle`, `Arc<Mutex<...>>`, `String`, klonované `struct`).
- Při zápisu do `Arc<Mutex<...>>` ověř, že vnitřní typy jsou `Send` (neobsahují raw pointery `HWND`/`*mut c_void` uložené napříč vlákny; místo `HWND` ukládej `isize` a přetypuj až uvnitř `unsafe` Win32 volání).

---

## 2. Konfigurace Tauri a Windows NSIS instalátor

- **`/src-tauri/windows/Czech.nsh`**: vždy ukládat jako **UTF-8 bez BOM** (Tauri bundler při sestavení BOM přidá sám; soubor s existujícím BOM způsobí pád NSIS kompilátoru).
- **`/src-tauri/tauri.conf.json`**:
  - Nikdy ručně nepřidávej do `bundle.resources` soubory, které nejsou v repozitáři (např. `resources/ffmpeg.exe` si doplňuje až GitHub Actions workflow při buildu).
  - Ověř platný JSON bez trailing čárek a komentářů.
- **Synchronizace verze**:
  - Verze v `/src-tauri/tauri.conf.json` (`"version"`) a `/src-tauri/Cargo.toml` (`version =`) musí být platný semver bez prefixu `v` (např. `1.3.0`) a vzájemně shodné.
  - Git tag má formát `v1.3.0` (workflow z něj verzi automaticky propíše do obou souborů).

---

## 3. Frontend (TypeScript / React / Vite)

- Po každé změně **vždy** spustit obě kontroly současně:
  - `npm run lint` (`tsc --noEmit`) — musí skončit s 0 chybami.
  - `npm run build` (`vite build`) — musí skončit s 0 chybami.
- Veškerá volání desktopového Tauri IPC (`window.__TAURI__`, `invoke`, `listen`) musí být chráněna kontrolou `isTauriDesktop()`, aby webová verze fungovala bez chyb v běžném prohlížeči.
- Každý importovaný npm balíček musí být v `package.json`.

---

## 4. GitHub Actions workflow (`/.github/workflows/build-windows.yml`)

- Nemíchej shell syntaxi: kroky s `shell: pwsh` používají výhradně PowerShell (`$env:...`), kroky s `shell: bash` výhradně Bash (`$VAR`).
- Při úpravě `tauri.conf.json` za běhu (např. přes `node -e`) vždy validuj, že výstupní JSON zůstane platný a nepřepíše ostatní klíče v `bundle`.

---

## 5. Povinný před-buildový checklist (před každým dokončením změny v `src-tauri/`)

Než prohlásíš úpravu za hotovou a připravenou pro GitHub build, zkontroluj v upravených `.rs` souborech těchto 6 bodů:

1. **Všechny `.lock()` bloky:** končí každé `if let Ok(...) = state...lock() { ... };` středníkem `;` (žádné `E0597`)?
2. **Importy a `Cargo.toml`:** jsou všechny použité `windows_sys` moduly uvedené ve `features` v `Cargo.toml` a skryté pod `#[cfg(windows)]`?
3. **Žádné `Send` / raw pointery v `Mutex`:** neukládá se někde `HWND` / raw pointer mimo lokální `unsafe` blok?
4. **Žádné zbytečné `mut` a mrtvý kód:** jsou všechny `mut` proměnné/closure opravdu mutované a importy použité?
5. **Registrace příkazů a schopností:** je každý nový `#[tauri::command]` v `generate_handler![]` a odpovídají `camelCase` názvy polí TypeScript typům?
6. **Frontend validace:** prošly `tsc --noEmit` i `vite build` bez jediné chyby?
