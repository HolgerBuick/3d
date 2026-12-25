# Algorithmen: viele Einzelprobleme, wenige gemeinsame Ursachen

Sammlung von Verfahren, die für diese App in Frage kommen, geordnet nach der
Ursache, die sie beheben. Stand Dezember 2026.

## Der Leitgedanke

Die meisten Fehler entstehen, weil ein früher Schritt **hart entscheidet** (dieser
Bildpunkt gehört dazu oder nicht) und ein späterer das nicht mehr ändern kann.
Dagegen hilft nicht eine Regel je Fehlerfall, sondern: Wahrscheinlichkeiten
weitergeben, alle Fotos gemeinsam urteilen lassen, und abwechselnd das eine aus
dem anderen neu schätzen (Umrisse ↔ Form ↔ Kameras).

## 1. Falsche Umrisse

Symptome: Henkel fehlt, Tisch klebt am Gegenstand, halber Gegenstand fehlt,
Rand zu weit, Weißes für Zeitungspapier gehalten.

**Umgesetzt: gemeinsame Schätzung** (`js/consensus.js`), nach
[Kolev, Brox & Cremers 2011](https://cvg.cit.tum.de/_media/spezial/bib/kbc_pami11.pdf)
und GrabCut (Rother et al. 2004). Jeder Bildpunkt wird nach drei Belegen
beurteilt: Urteil der Erkennung, Farbe, und ob dort nach allen anderen Fotos
überhaupt etwas sein kann. Erst nachsichtig, dann streng.

Das Verfahren greift nur ein, wenn beides gilt:

1. Die Umrisse widersprechen sich (die gemeinsame Form füllt sie zu weniger als
   93 %). Sonst bleibt alles wie bisher.
2. Gegenstand und Umgebung sind an der Farbe zu unterscheiden. Sonst würde es
   raten.

Messung mit erfundenen Gegenständen bekannter Form (`node test/outlines.mjs`;
Übereinstimmung mit der Wahrheit, 1 = vollkommen, die Grenze des Umrissverfahrens
liegt hier bei 0,7 bis 0,8):

| Fehler in den Umrissen | Tasse vorher → nachher | Spielzeug vorher → nachher |
| --- | --- | --- |
| Teil auf zwei Dritteln der Fotos weggelassen | 0,75 → 0,80 | 0,08 → 0,71 |
| Tischstück klebt daran | 0,80 → 0,80 | 0,71 → 0,71 |
| halb fehlend (jedes fünfte Foto) | 0,05 → 0,80 | 0,11 → 0,71 |
| alles gemischt | 0,34 → 0,80 | 0,31 → 0,71 |
| Umriss rundum zu weit | 0,54 → 0,80 | 0,48 → 0,71 |

„Vorher“ ist hier das bloße Ausschneiden mit leichtem Überstimmen, nicht die
ganze frühere App mit ihren Zusatzregeln.

**Grenze:** Weiß auf hellem Tisch. Farbe sagt dort nichts, das Verfahren hält
sich heraus. Ohne diese Sperre wurden die Kanten einer weißen Klammer auf
Zeitung sichtbar ausgefranst, obwohl die Kennzahl „Übereinstimmung“ stieg: Sie
misst gegen die neuen Umrisse und darf nicht allein entscheiden. Ein Versuch,
der Form mehr Gewicht zu geben, schwankte stark und wurde verworfen.

**Noch nicht gezeigt:** ein Gewinn an echten Fotos. In den vorhandenen
App-Tests widersprechen sich die Umrisse nie, das Verfahren wird dort also nicht
gebraucht. Die Schwellen (93 %, Farbüberlappung 0,25) sind an erfundenen Szenen
bestimmt. Außerdem: Fehlt nur ein kleines Teil wie ein Henkel, bleibt die Form
meist über 93 %; dafür ist weiter `sfm/repair.js` zuständig.

Nächste Kandidaten:

- **Kanten statt nur Farbe**: die Trennlinie per Graph Cut an Helligkeitskanten
  legen. Hilft bei Weiß auf Weiß, wo eine Schattenkante das einzige Zeichen ist.
- **Verfolgen statt einzeln erkennen**: ein Netz mit Gedächtnis (Art von Cutie
  oder SAM 2 in klein) trägt den Gegenstand von Foto zu Foto; einmal Antippen
  genügt. Braucht ein zweites Modell auf dem Handy, Größe und Tempo ungeprüft.

## 2. Zu wenig Muster für die Kameras

Symptome: einfarbige Dinge, „nur x von y Fotos ließen sich zusammensetzen“.

- **Gelernte Merkmale** (XFeat, ALIKED mit LightGlue) finden auf schwach
  gemusterten Flächen oft mehr als SIFT. Ersetzt `features.js`/`match.js`;
  braucht eine Laufzeit für ONNX-Modelle. Größe und Gewinn ungeprüft.
- **Schleife Kameras ↔ Umrisse**: Nach Schritt 1 sind die Umrisse besser, damit
  lassen sich die Kameras nachziehen (es gibt schon `sfm/looks.js`). Kein neues
  Modell nötig, deshalb der nächste sinnvolle Versuch.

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

Ein neues Verfahren kommt nur hinein, wenn ein Test mit bekannter Wahrheit es
besser zeigt und die vorhandenen Tests weiter bestehen. Was noch fehlt: ein
Prüfstand mit echten Handy-Videos (Googles Objectron), damit erfundene Szenen
nicht täuschen.

## Große Modelle, die ausscheiden

Netze, die aus Fotos direkt ein 3D-Modell raten (TripoSR und ähnliche), sind für
den Browser auf dem Handy derzeit zu groß (Hunderte Megabyte bis Gigabytes) und
erfinden ungesehene Seiten.
