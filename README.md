# Foto zu 3D

Eine Web-App, die aus Fotos eines Gegenstands ein 3D-Modell macht, das man mit dem
Finger drehen kann. Alles wird auf dem Handy berechnet, Fotos werden nie hochgeladen.

## Aufs Handy bringen

1. Auf GitHub **Settings → Pages** öffnen.
2. **Deploy from a branch** wählen, dann `main` und `/ (root)`, dann **Save**.
3. Nach ein bis zwei Minuten steht dort eine Adresse. Auf dem Handy öffnen.
4. **Installieren** tippen. Auf dem iPhone in Safari: Teilen-Symbol → *Zum
   Home-Bildschirm*. Danach funktioniert die App auch ohne Internet.

## Aufnehmen

**Frei aufnehmen** ist der einfachste Weg, für alles mit Muster, Schrift oder vielen
Einzelheiten:

1. Gegenstand groß in den Kreis halten oder hinstellen. Viel Licht.
2. Auf **Start** tippen und ihn langsam in der Hand drehen, oder langsam um ihn
   herumgehen. Die App macht die Bilder von selbst.
3. Alle Seiten zeigen. Zum Umgreifen auf **Pause** tippen. Die Hand wird erkannt und
   nicht mitgebaut.
4. **3D-Modell erstellen**.

Reihenfolge, Richtung und Abstand sind egal, und Bilder von etwas anderem sortiert die
App aus. Es geht auch mit einem **Video** oder Fotos aus der Galerie. Fehlt eine Seite,
nimm danach **weitere Fotos** auf.

**Auf einem Teller** gelingen auch einfarbige Dinge ohne Muster:

1. Gegenstand auf einen Teller stellen, ruhiger Hintergrund.
2. Handy fest anlehnen, etwas höher als der Gegenstand. **Das Handy bleibt stehen,
   der Gegenstand dreht sich.** Das erste Foto machen.
3. Teller ein Stück weiterdrehen und Hand wegnehmen: Die App löst von selbst aus. So
   einmal ganz herum.
4. Umrisse prüfen: Nur der Gegenstand soll hell sein. Sonst im Bild auf ihn tippen.
   Bei Tassen, Schalen und Vasen **Innen hohl** wählen.
5. Empfohlen: **Runde von oben aufnehmen**, mit dem Handy höher und schräg nach unten.

Beim freien Aufnehmen prüft die App jedes Bild sofort: Sie zeigt, wie viele schon zusammenhängen,
und warnt gleich, wenn das Muster nicht reicht oder du zu schnell drehst.

Während der Berechnung zeigt ein Fenster jeden Schritt, die ungefähre Restzeit und am Ende
immer, ob es geklappt hat und warum nicht. Mit **Prüfbild teilen** bekommst du ein Bild mit
allen Fotos und dem, was die App darauf erkannt hat; damit lässt sich ein Fehler finden.

Mit **Drehvideo machen und teilen** entsteht ein kurzes Video, das jeder ohne die App
ansehen kann.

Eine kleine KI auf dem Handy erkennt den Gegenstand. Sie wird beim ersten Mal geladen
(24 MB) und funktioniert danach auch ohne Internet. Auch wenn der Teller beim Drehen etwas
verrutscht, gleicht die App das aus. Kameraneigung, Drehrichtung und ungleiche Drehschritte findet die App selbst heraus.

Fotos und Einstellungen werden laufend auf dem Handy gesichert. Wird die App beim Wechsel
zu einer anderen App beendet, macht sie beim nächsten Öffnen dort weiter.

## Grenzen

- Vertiefungen misst die App, indem sie benachbarte Fotos vergleicht. Dafür müssen
  sie gemustert und auf mehreren Fotos gut zu sehen sein. Sonst werden sie ausgefüllt.
  Bei „Innen hohl“ ist die Wandstärke geschätzt, nicht gemessen.
- Dinge ohne Muster setzt die App nach Umriss und Farbflächen zusammen. Das gelingt bei
  kantigen Dingen mit zwei oder mehr Farben gut, dauert aber einige Minuten, und
  Vertiefungen fehlen. Ganz einfarbig oder fast gleich von allen Seiten: besser auf dem Teller
  aufnehmen, oder auf eine Zeitung stellen und darum herumgehen.
- Glas und Glänzendes gelingt, wenn es rund ist (Gläser, Flaschen, Dosen, Schüsseln) und
  auf etwas Gemustertem steht. Die App erkennt die runde Form an den Umrissen und
  verlässt sich nicht auf die Spiegelungen. Unter dem fertigen Modell lässt sich
  „Glas“ (durchsichtig) oder „Glänzend“ einstellen. Spiegel und eckiges Glas gelingen schlecht.
- Steht der Gegenstand auf einer bunten Unterlage, kann ein andersfarbiges Teil wie ein
  Henkel fehlen, wenn die Erkennung es auf vielen Fotos übersieht.
- Was auf keinem Foto zu sehen ist, wird geraten und bleibt einfarbig.
- Die Proportionen stimmen, die wirkliche Größe ist unbekannt.

## For developers

Plain JavaScript without a build step. Serve the folder with any web server, e.g.
`python3 -m http.server`. The camera needs HTTPS or `localhost`.

| File | Purpose |
| --- | --- |
| `js/app.js` | User interface, photo import, camera |
| `js/capture.js` | Hands-free shutter |
| `js/photos.js`, `js/frames.js` | Loading photos; picking sharp pictures from camera or video |
| `js/look.js`, `js/hands.js` | The networks that recognise the object and the hand holding it |
| `js/recognise.js`, `js/recognise-worker.js` | Runs it in the background |
| `js/segment.js` | Turns its result, or a comparison with the background, into an outline |
| `js/geometry.js` | Camera and turntable model |
| `js/making.js`, `js/steps.js` | The window shown while a model is made: steps, time left, how it ended |
| `js/live.js`, `js/sfm/live.js` | While pictures are taken: do they fit together, is there enough pattern |
| `js/report.js` | One picture of all photos and what was recognised, to find out what went wrong |
| `js/reconstruct.js`, `js/worker.js`, `js/crew.js` | The way from photos to model; spreading the work over processor cores |
| `js/sfm/` | Free photos: structure from motion (`features` SIFT, `match`, `pose` minimal solvers, `mapper` incremental mapping, `adjust` bundle adjustment, `outlines` has wrongly recognised photos looked at again once the cameras are known, `ground` finds the table, `looks` finds the cameras of plain things from outlines and areas of colour, after BARF and Plenoxels, `gpu` does the same on the graphics chip where that is possible and faster, `arrange` puts it together) |
| `js/turntable.js` | Photos on a plate: camera positions from outlines alone |
| `js/calibrate.js` | Finds camera tilt, axis and turning angles from the outlines |
| `js/pattern.js` | Refines the angles by following the surface pattern |
| `js/align.js` | Fits the second round of photos to the first |
| `js/carve.js`, `js/mesh.js` | Carves the shape, builds the mesh |
| `js/depth.js` | Measures hollows by comparing neighbouring photos |
| `js/round.js` | Glasses, bottles, tins: a round body from outlines alone, its handle, whether it is glass |
| `js/texture.js` | Covers the mesh with the photos |
| `js/viewer.js`, `js/glb.js`, `js/store.js` | 3D view, `.glb` export, saved models and work in progress |
| `js/install.js`, `sw.js`, `manifest.webmanifest` | Installing, sharing, offline use |
| `js/demo.js` | Draws the example photos |
| `js/zip.js` | All photos in one file, to try out what went wrong |

Besides the automatic tests, the app was tried on real phone videos with measured
camera positions from Google's [Objectron](https://github.com/google-research-datasets/Objectron)
collection. They are not part of this repository.

When adding a file, also list it in `sw.js` and raise the cache number there.

Test (needs Playwright with Chromium): `node test/e2e.mjs`.
Free photos: `node test/free.mjs [picture.png] [plain | number of motifs]` (fewer motifs are harder). What people see meanwhile: `node test/making.mjs`. Automatic pictures and video: `node test/film.mjs camera|file` (`camera picture.png poor`: is there a warning in time?). A sliding plate: `node test/slip.mjs`. Hollows (Node only): `node test/depth.mjs`. Being closed midway: `node test/resume.mjs`. Recognition that fails to load: `node test/blind.mjs`. Round, shiny and clear things (Node only): `node test/round.mjs`. Plain things without a pattern (Node only): `node test/looks.mjs`; thin ones: `node test/thin.mjs`. What the app advises for them, a newspaper: `node test/news.mjs`. A cup turned by hand in large steps: `node test/cup.mjs`. A recognition that gets stuck, and giving up: `node test/stuck.mjs`. Graphics chip: `node test/gpu.mjs`. Bad input (Node only): `node test/robust.mjs`. Loose pieces no photo shows (Node only): `node test/phantom.mjs`. Outlines that show only a part, like the picture on a box (Node only): `node test/parts.mjs`. Photos lost by a slip, a bad file or a tap at the wrong moment, and starting without a network: `node test/keep.mjs`

Which algorithms could help with what is collected in [ALGORITHMEN.md](ALGORITHMEN.md) (German).

[three.js](https://threejs.org) is included in `vendor/` under the MIT licence,
[MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision 0.10.14 with its
"Magic Touch" and "Hand Landmarker" models in `vendor/vision/` under the Apache 2.0 licence.

The free way follows Schönberger & Frahm, *Structure-from-Motion Revisited* (2016);
features after Lowe (2004), searching stretched pictures after Morel & Yu (2009), five-point solver after Nistér (2004), matching after Cheng
et al. (2014). Own implementation, no code taken over.
