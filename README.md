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

1. Runder Teller vor einfarbigem Hintergrund, dessen Farbe im Gegenstand nicht
   vorkommt. Helles, gleichmäßiges Licht.
2. Handy fest anlehnen, etwas höher als der Gegenstand.
3. **Mit der Kamera aufnehmen**: zuerst den leeren Teller fotografieren.
4. Gegenstand in die Mitte stellen. Die App löst von selbst aus, sobald die Hand
   weg ist. Teller Schritt für Schritt einmal ganz herumdrehen.
5. Umrisse prüfen. Bei Tassen, Schalen und Vasen **Innen hohl** wählen.
6. Empfohlen: **Runde von oben aufnehmen**. Das Handy steht dabei höher und schaut
   schräg nach unten. Der Gegenstand darf dafür neu hingestellt werden, nur aufrecht.
7. **3D-Modell erstellen**. Mit **Drehvideo machen und teilen** entsteht ein kurzes
   Video, das jeder ohne die App ansehen kann.

Kameraneigung, Drehrichtung und ungleiche Drehschritte findet die App selbst heraus.

## Grenzen

- Die Form entsteht aus Umrissen. Vertiefungen werden ausgefüllt. Bei „Innen hohl“
  ist die Wandstärke geschätzt, nicht gemessen.
- Glas, Spiegelndes und Dinge in der Farbe des Hintergrunds gelingen schlecht.
- Die Unterseite ist auf keinem Foto zu sehen und bleibt einfarbig.
- Die Proportionen stimmen, die wirkliche Größe ist unbekannt.

## For developers

Plain JavaScript without a build step. Serve the folder with any web server, e.g.
`python3 -m http.server`. The camera needs HTTPS or `localhost`.

| File | Purpose |
| --- | --- |
| `js/app.js` | User interface, photo import, camera |
| `js/capture.js` | Hands-free shutter |
| `js/segment.js` | Finds the object's outline in a photo |
| `js/geometry.js` | Camera and turntable model |
| `js/calibrate.js` | Finds camera tilt, axis and turning angles from the outlines |
| `js/pattern.js` | Refines the angles by following the surface pattern |
| `js/align.js` | Fits the second round of photos to the first |
| `js/carve.js` | Carves the shape and builds the mesh |
| `js/texture.js` | Covers the mesh with the photos |
| `js/viewer.js`, `js/glb.js`, `js/store.js` | 3D view, `.glb` export, saved models |
| `js/install.js`, `sw.js`, `manifest.webmanifest` | Installing, sharing, offline use |
| `js/demo.js` | Draws the example photos |

When adding a file, also list it in `sw.js` and raise the cache number there.

Test (needs Playwright with Chromium): `node test/e2e.mjs`

[three.js](https://threejs.org) is included in `vendor/` under the MIT licence.
