# Algorithmen: viele Einzelprobleme, wenige gemeinsame Ursachen

Sammlung von Verfahren, die für diese App in Frage kommen, geordnet nach der
Ursache, die sie beheben. Stand Dezember 2026.

## Der Leitgedanke

Die meisten Fehler entstehen, weil ein früher Schritt **hart entscheidet** (dieser
Bildpunkt gehört dazu oder nicht) und ein späterer das nicht mehr ändern kann.
Dagegen hilft nicht eine Regel je Fehlerfall, sondern: Wahrscheinlichkeiten
weitergeben, alle Fotos gemeinsam urteilen lassen, und abwechselnd das eine aus
dem anderen neu schätzen (Umrisse ↔ Form ↔ Kameras).

## Befund an echten Videos

Zwölf Handyvideos aus Googles
[Objectron](https://github.com/google-research-datasets/Objectron) (Schuhe,
Tassen, Kameras, Müslischachteln, Flaschen, Bücher), je 32 Bilder, die Kameras
mit den mitgelieferten Messungen verglichen (Dezember 2026):

- **Kameras meist sehr gut:** bei 11 von 12 Videos 1–2° (Median) daneben, nur bei
  der Tasse `cup_0` 7,6° (dort warnt die App).
- **Umrisse öfter falsch als gedacht:** Sie zeigen manchmal nur einen Teil des
  Gegenstands. Seit das behoben ist (siehe unten), gelingen `cereal_box_1` (vorher
  abgelehnt) und `camera_1` (alle 32 statt 23 Fotos, 1,1° statt 2,5°).
- Was noch schlecht aussieht: spiegelnde und dunkle Stellen (Unterseite von
  `camera_0`), Rückseiten, die kein Foto zeigt (geraten), und `cup_0`.

## 1. Falsche Umrisse

**Versucht und wieder entfernt:** alle Umrisse bei Widersprüchen gemeinsam aus
Erkennung, Farbe und Form neu schätzen (nach
[Kolev, Brox & Cremers 2011](https://cvg.cit.tum.de/_media/spezial/bib/kbc_pami11.pdf)).
In erfundenen Szenen mit absichtlich verdorbenen Umrissen half es sehr
(Übereinstimmung 0,08 → 0,71). An den echten Videos griff es nur dort ein, wo
die Kameras falsch waren, und machte es nicht besser. Steht in der
Git-Geschichte (`js/consensus.js`), falls echte Fotos mit falschen Umrissen
auftauchen. Lehren daraus:

- Farbe sagt nichts bei Weiß auf Hell; dort franste es Kanten aus.
- Die Kennzahl „fit“ misst gegen die neuen Umrisse und schönt sich selbst.

**Eingebaut: Teilumrisse zusammensetzen** (`refocus` in `js/sfm/outlines.js`,
`node test/parts.mjs`). Im Video `cereal_box_1` hielt die Erkennung in einem
Drittel der Fotos nur die aufgedruckte Schüssel für den Gegenstand. Die
Abstimmung duldete 20 % falsche Umrisse, schrumpfte auf die Schüssel und ersetzte
sogar richtige Umrisse durch falsche; die App lehnte ab. Jetzt:

- Wie viele Umrisse falsch sein dürfen (20, 30 oder 40 %), entscheidet sich
  danach, bei welcher Annahme die meisten zusammenpassen.
- Findet die Erkennung nur Teile, werden sie vereinigt, und es wird gezielt dort
  nachgefragt, wo laut gemeinsamer Form noch etwas fehlt.

- Ergänzt wird nur, wo auch bekannte Punkte des Gegenstands liegen. Sonst käme die
  Nachbarschachtel im Regal dazu (`cereal_box_0`). Gemessen: beim Nachbarn höchstens
  11 % der sonstigen Punktdichte, bei echten Teilen mindestens 40 %; Grenze 20 %.
- Zuerst kommen die Fotos dran, die sonst wegfielen, denn die Zeit ist begrenzt.

Ergebnis: `cereal_box_1` mit 31 von 32 Fotos, Kameras 1,7° genau, erkennbare Schachtel
mit kleiner Kerbe. Auch die vorher zerbrochene Tasse `cup_1` ist jetzt ganz, obwohl
„fit“ dort von 0,95 auf 0,87 sank. Umgekehrt sah man die angewachsene
Nachbarschachtel an keiner Kennzahl: Immer auch die Bilder ansehen. Grenze: Ab
etwa 40 % falschen Umrissen ist nicht mehr entscheidbar, was der Gegenstand ist.

Weitere Kandidaten: Trennlinie per Graph Cut an Helligkeitskanten; ein Netz mit
Gedächtnis, das den Gegenstand von Foto zu Foto verfolgt.

## Loses Teil hinter dem Gegenstand (behoben)

Wo nie eine Kamera hingesehen hat, lassen die Umrisse Platz für Phantome; bei
einer Müslischachtel stand eine große schwarze Platte daneben. Jetzt kommt ein
loses Teil, das kein einziges Foto zeigt, nicht ins Modell (`js/texture.js`,
`node test/phantom.mjs`).

## 2. Zu wenig Muster für die Kameras

Symptome: einfarbige Dinge, „nur x von y Fotos ließen sich zusammensetzen“.

- **Gelernte Merkmale** (XFeat, ALIKED mit LightGlue) finden auf schwach
  gemusterten Flächen oft mehr als SIFT. Ersetzt `features.js`/`match.js`;
  braucht eine Laufzeit für ONNX-Modelle. Größe und Gewinn ungeprüft.
- **Falsche Kameras bemerken** (eingebaut): Muss bei mehr als einem Fünftel der
  Fotos der Umriss verworfen werden, meldet die App keinen Erfolg mehr, sondern
  sagt, dass Aufnahmeorte vermutlich falsch sind. An den echten Videos trennt das
  sauber: Tasse 13 von 32 und `camera_1` 9 von 23 (beide wirklich falsch), sonst
  höchstens 2 von 32.

## Steil von oben gefilmt (behoben)

Ein Schuh, 134° umrundet, wurde abgelehnt („nur von einer Seite, ungefähr 40°“),
obwohl alle 32 Kameras auf 1° stimmten. Von steil oben ändert sich die
Blickrichtung kaum, auch wenn man weit herumgeht. Jetzt zählt zusätzlich, wie weit
man um die Hochachse gegangen ist (`turned` in `js/sfm/arrange.js`): Das Modell
wird gebaut, und die App sagt, dass Höhen teilweise geraten sind und das Handy
tiefer gehalten werden soll (`node test/news.mjs "" steep`).

## 3. Vertiefungen und glatte Flächen fehlen

Umrisse können nichts Hohles zeigen.

- **Tiefe aus einem Bild** (Depth Anything V2 Small, rund 25–50 MB) als weiterer
  Beleg in `depth.js`, an die Kameras angepasst. Gewinn ungeprüft.
- **PatchMatch-Stereo** statt des jetzigen Vergleichs: genauer, deutlich teurer.

## 4. Aussehen der Oberfläche

- **Nähte beim Bekleben**: eine Ansicht je Fläche per Energie-Minimierung wählen
  und Helligkeit angleichen (Waechter et al. 2014).
- **Gaussian Splatting** auf dem Handy
  ([PocketGS](https://arxiv.org/abs/2601.17354) berichtet etwa 4 Minuten auf
  einem iPhone 15). Schöner bei Glanz und Feinem, aber kein Netz für `.glb`.

## 5. Messen, bevor man ändert

Ein neues Verfahren kommt nur hinein, wenn es an **echten** Videos etwas zeigt
und die vorhandenen Tests weiter bestehen. Erfundene Szenen allein haben hier
getäuscht.

## Große Modelle, die ausscheiden

Netze, die aus Fotos direkt ein 3D-Modell raten (TripoSR und ähnliche), sind für
den Browser auf dem Handy derzeit zu groß (Hunderte Megabyte bis Gigabytes) und
erfinden ungesehene Seiten.
