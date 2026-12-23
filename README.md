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

1. Gegenstand auf einen Teller stellen. Helles, gleichmäßiges Licht, ruhiger
   Hintergrund.
2. Handy fest anlehnen, etwas höher als der Gegenstand. **Das Handy bleibt stehen,
   der Gegenstand dreht sich.**
3. **Mit der Kamera aufnehmen** und das erste Foto machen.
4. Teller ein Stück weiterdrehen und Hand wegnehmen: Die App löst von selbst aus. So
   einmal ganz herum.
5. Umrisse prüfen: Nur der Gegenstand soll hell sein. Sonst im Bild auf ihn tippen.
   Bei Tassen, Schalen und Vasen **Innen hohl** wählen.
6. Empfohlen: **Runde von oben aufnehmen**. Das Handy steht dabei höher und schaut
   schräg nach unten. Der Gegenstand darf dafür neu hingestellt werden, nur aufrecht.
7. **3D-Modell erstellen**. Mit **Drehvideo machen und teilen** entsteht ein kurzes
   Video, das jeder ohne die App ansehen kann.

Eine kleine KI auf dem Handy erkennt den Gegenstand. Sie wird beim ersten Mal geladen
(16 MB) und funktioniert danach auch ohne Internet. Auch wenn der Teller beim Drehen etwas
verrutscht, gleicht die App das aus. Kameraneigung, Drehrichtung und ungleiche Drehschritte findet die App selbst heraus.

Fotos und Einstellungen werden laufend auf dem Handy gesichert. Wird die App beim Wechsel
zu einer anderen App beendet, macht sie beim nächsten Öffnen dort weiter.

## Grenzen

- Vertiefungen misst die App, indem sie benachbarte Fotos vergleicht. Dafür müssen
  sie gemustert und auf mehreren Fotos gut zu sehen sein. Sonst werden sie ausgefüllt.
  Bei „Innen hohl“ ist die Wandstärke geschätzt, nicht gemessen.
- Mit dem Handy um den Gegenstand herumzulaufen funktioniert nicht.
- Glas und Spiegelndes gelingen schlecht.
- Die Unterseite ist auf keinem Foto zu sehen und bleibt einfarbig.
- Die Proportionen stimmen, die wirkliche Größe ist unbekannt.

## For developers

Plain JavaScript without a build step. Serve the folder with any web server, e.g.
`python3 -m http.server`. The camera needs HTTPS or `localhost`.

| File | Purpose |
| --- | --- |
| `js/app.js` | User interface, photo import, camera |
| `js/capture.js` | Hands-free shutter |
| `js/look.js` | The object recognition network |
| `js/recognise.js`, `js/recognise-worker.js` | Runs it in the background |
| `js/segment.js` | Turns its result, or a comparison with the background, into an outline |
| `js/geometry.js` | Camera and turntable model |
| `js/calibrate.js` | Finds camera tilt, axis and turning angles from the outlines |
| `js/pattern.js` | Refines the angles by following the surface pattern |
| `js/align.js` | Fits the second round of photos to the first |
| `js/carve.js` | Carves the shape and builds the mesh |
| `js/depth.js` | Measures hollows by comparing neighbouring photos |
| `js/texture.js` | Covers the mesh with the photos |
| `js/viewer.js`, `js/glb.js`, `js/store.js` | 3D view, `.glb` export, saved models and work in progress |
| `js/install.js`, `sw.js`, `manifest.webmanifest` | Installing, sharing, offline use |
| `js/demo.js` | Draws the example photos |

When adding a file, also list it in `sw.js` and raise the cache number there.

Test (needs Playwright with Chromium): `node test/e2e.mjs`.
A sliding plate: `node test/slip.mjs`. Hollows (Node only): `node test/depth.mjs`. Being closed midway: `node test/resume.mjs`. Bad input (Node only): `node test/robust.mjs`

[three.js](https://threejs.org) is included in `vendor/` under the MIT licence,
[MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision 0.10.14 with its
"Magic Touch" model in `vendor/vision/` under the Apache 2.0 licence.
