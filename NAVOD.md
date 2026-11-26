# AnkiPad – návod

Offline webová aplikace pro iPad, která otevírá balíčky z Anki (`.apkg`, `.colpkg`).

## Jak ji dostat na iPad

Aby aplikace fungovala offline, musí být jednou načtená přes **https**. Stačí nahrát obsah této složky na libovolný bezplatný statický hosting:

**GitHub Pages (doporučeno, zdarma a natrvalo)**
1. Na github.com si vytvořte účet a nový veřejný repozitář (např. `ankipad`).
2. *Add file → Upload files* a přetáhněte do okna **obsah** složky `anki-ipad` (index.html, složky js, css, lib, icons…).
3. *Settings → Pages → Branch: main / (root) → Save*.
4. Za minutu bude aplikace na adrese `https://<vaše-jméno>.github.io/ankipad/`.

**Netlify Drop (nejrychlejší)**: na app.netlify.com/drop přetáhněte složku `anki-ipad`. Aby adresa nevypršela, je potřeba si zdarma založit účet.

## Instalace na iPadu

1. Otevřete adresu v **Safari**.
2. Tlačítko Sdílet → **Přidat na plochu**.
3. Spouštějte ji z ikony na ploše. Od té chvíle funguje i bez internetu.

> Data se ukládají přímo v iPadu (u aplikace na ploše odděleně od Safari). Občas si v Nastavení → **Exportovat zálohu** uložte zálohu do Souborů.

## Import balíčků

Balíčky → **Importovat** → vyberte `.apkg` ze Souborů / iCloud Drive. Podporovány jsou staré i nové formáty Anki (včetně Anki 23+ a 25+), obrázky, zvuky i průběh opakování.

## Ovládání klávesnicí

| Klávesa | Akce |
|---|---|
| Mezerník / Enter | ukázat odpověď, pak „Dobré“ |
| 1 2 3 4 | Znovu / Těžké / Dobré / Snadné |
| Z nebo ⌘Z | vrátit poslední odpověď |
| E | upravit poznámku |
| R | přehrát zvuk znovu |
| − / = | odložit kartu / poznámku |
| @ / ! | pozastavit kartu / poznámku |
| I | informace o kartě |
| Ctrl+1…7 | příznak |
| ⌘↩ (v editoru) | uložit / přidat |
| ⌘⇧C (v editoru) | vložit cloze |

U karet s `{{type:Pole}}` se objeví pole pro psaní. Po Enteru se odpověď porovná po znacích jako v Anki. Funguje i `{{type:cloze:Text}}` a `{{type:nc:Pole}}` (ignoruje diakritiku).

## Co aplikace umí

- Šablony karet Anki: pole, `{{#…}}`/`{{^…}}`, `{{FrontSide}}`, cloze (i vnořené a s nápovědou), `hint:`, `text:`, `furigana:`, `tts:`, CSS a JavaScript ze šablon
- Plánovač SM-2 se stejnými intervaly jako Anki, volitelně FSRS
- Limity a možnosti balíčků, předvolby, pijavice, odkládání, pozastavení, příznaky, vrácení odpovědi
- Prohlížeč s hledáním (`deck:`, `tag:`, `is:due`, `prop:ivl>10` …), editor poznámek, přidávání karet včetně obrázků
- Správa typů poznámek, polí a šablon
- Statistiky, zvuky, matematika `\( … \)` a `\[ … \]` (KaTeX)
- Záloha a obnova

## Co zatím chybí oproti desktopovému Anki

Synchronizace s AnkiWeb (záměrně), export zpět do `.apkg`, Image Occlusion, plné filtrované balíčky, optimalizace parametrů FSRS, doplňky a obrázky LaTeXu, které Anki předem nevygenerovalo.

## Úpravy aplikace

Po změně souborů spusťte `python3 build-sw.py` (obnoví seznam souborů pro offline režim) a složku znovu nahrajte. Aplikace na iPadu se aktualizuje při dalším spuštění s internetem.
