# Baukasse

Schwester-App zum Haushaltsbuch: sammelt alle Kosten für Hauskauf, Renovierung, Smarthome, Garten und Entsorgung.
Auf GitHub liegt nur der App-Code. Deine Kosten liegen in der Datei `Hauskosten-Daten.json` in deinem Google Drive.
Die Internetadresse und die Datei im Drive heißen weiterhin „Hauskosten“, damit alles verbunden bleibt.

## Einmalig einrichten

1. **Hosting einschalten:** In diesem Repository **Settings → Pages**, bei „Branch“ **main** und **/ (root)** wählen, **Save**.
   Nach ein bis zwei Minuten steht dort die Adresse, z. B. `https://DEINNAME.github.io/Hauskosten/`.
2. **PC:** Adresse im selben Browser wie das Haushaltsbuch öffnen. Die Client-ID wird übernommen.
   **Einstellungen → Mit Google verbinden**.
3. **Tags wählen:** In den Einstellungen die Tags antippen, deren Buchungen übernommen werden sollen.
4. **Handy:** Adresse öffnen, in den Einstellungen verbinden. Fehlt die Client-ID, kopiere sie aus dem Haushaltsbuch
   (dort unter Einstellungen). Es muss dieselbe sein, sonst darf die App die Haushaltsbuch-Datei nicht lesen.
5. **Installieren:** PC über das Symbol in der Adresszeile, Android über Menü ⋮ → *App installieren*.

An der Google-Einrichtung selbst musst du nichts ändern.

## Übernahme aus dem Haushaltsbuch

- Getaggte Buchungen erscheinen auf der Übersicht, sobald beide Apps abgeglichen haben. Dort zuordnen, aufteilen oder löschen.
- Entfernst du den Tag oder löschst die Buchung im Haushaltsbuch, bleibt der Eintrag hier erhalten.
- Betrag, Datum und Notiz werden nachgezogen. War die Buchung aufgeteilt, bittet die App um eine Prüfung.
- Einnahmen mit Tag, z. B. eine Förderung, mindern die Kosten.
- Hier Gelöschtes kommt nicht wieder. Unter Einstellungen kannst du es zurückholen.
- Diese App liest die Haushaltsbuch-Datei nur und ändert sie nie.

## Für Änderungen am Code

- `core.js` enthält Rechnen und Abgleich, `app.js` die Oberfläche. Tests: `node --test test/core.test.js`
- Nach jeder Änderung in `sw.js` die Zahl bei `hauskosten-v2` erhöhen.
