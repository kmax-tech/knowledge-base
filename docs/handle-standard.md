# Handle-Standard (Prägeort)

Der Autoren-Alias einer Note heißt **handle**; mit ihm wird verlinkt
(`[[handle]]`, kurz `[handle]`). Die Maschinen-Identität bleibt `note_id`
(nanoid8, von noteweave verwaltet) — Handles sind für Menschen, ids für die DB.

## Grammatik

```
^[a-z0-9][a-z0-9-]{1,39}$
```

Lowercase-Kebab, 2–40 Zeichen, beginnt alphanumerisch. Kein Unterstrich (die
Ref-Syntax akzeptiert ihn ebenfalls nicht — was nicht auflösen kann, soll
nicht parsen), keine Leerzeichen, kein Doppel-Hyphen, kein Rand-Hyphen (die
letzten beiden garantiert der Slugifier).

**Paper-Notes** benutzen das `authorYY`-Teilschema (`habernal18`; Kollision →
Titeltoken-Anhang `walton15-classification`, dann Buchstaben-Suffix) — eine
echte Teilmenge der Grammatik, geprägt von accessio bei der Library-Admission.

## Slugifier (Ableitung aus Freitext)

Pipeline, in dieser Reihenfolge:

1. Umlaut-Digraphen: `ä→ae ö→oe ü→ue Ä→ae Ö→oe Ü→ue ß→ss`
2. NFKD-Normalisierung, Combining Marks strippen, Nicht-ASCII strippen
3. lowercase; `[^a-z0-9-]+` → `-`; Hyphen-Runs kollabieren; Rand-Hyphen trimmen
4. Cap 40: Schnitt an der letzten Hyphen-Grenze ≤ 40 (Position ≥ 2), nie auf
   Hyphen endend

Beispiel: „Über Fzf & Picker" → `ueber-fzf-picker`.

## Aliases (Rename-Sicherheit)

Umbenennen bricht keine Refs: das alte Handle wandert ins Frontmatter-Feld
`aliases: [alt-name]`. `sync` spiegelt es in die Tabelle `handle_aliases`;
Refs lösen über id ODER handle ODER alias auf, ein Alias zeigt beim Rendern
den **aktuellen** Handle an. Ein Alias, der das Handle einer anderen Note
beschattet, ist ein Plan-Konflikt (sync bricht im Strict-Modus ab).

## Enforcement-Punkte

| Ort | Verhalten |
|---|---|
| `noteweave create` (`src/core/create-markdown.ts`) | Handle = Slug des Titels; explizites Handle wird validiert, Ablehnung nennt den konformen Slug |
| `sync`-Plan-Phase (`src/index/markdown-index.ts`) | ungültige Form → Finding + treat-as-absent (Note bleibt per id indexiert); Handles werden lowercase gespeichert |
| accessio-Admission (`accessio/library_handle.py`) | Shape-Gate; grammatik-widrige Bestands-Handles werden mit Vorschlag abgelehnt |
| `lib doctor` (accessio, Gruppe `alias`) | Grammatik-Scan über die DB + dangling-`[[…]]`-Scan über die Roots |

## Zwillings-Implementierungen

Slugifier und Grammatik existieren doppelt — TS (`src/core/handle.ts`) und
Python (`accessio/handle_naming.py`) — weil die Repos disjunkt bleiben
(Ownership-Grenzen). Der Drift-Schutz ist **kein Kommentar, sondern ein Test**:
beide Seiten laufen gegen `tests/fixtures/slug-parity.json`. Wer die Pipeline
ändert, ändert Fixture + beide Implementierungen.

## Kandidaten-Query (Picker)

Die eine SELECT-Definition für alle Auswahl-Werkzeuge (`noteweave pick`,
Emacs `my/insert-note-link`):

```sql
SELECT handle, title, path FROM markdown_files
WHERE handle IS NOT NULL AND path IS NOT NULL ORDER BY handle;
```
