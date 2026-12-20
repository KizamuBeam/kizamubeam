---
sidebar_position: 5
title: Layer und Schnitteinstellungen
description: Wie Layer funktionieren, die Modi Linie und Füllen und jede Schnitteinstellung von Durchgängen über Stege bis zu Anschnitten und Sub-Layern.
---

# Layer und Schnitteinstellungen

## Die Farbe ist der Layer

Jedes Objekt gehört zu einem Layer, und jeder Layer hat eine Farbe aus der Palette unten (00–29 sowie die Werkzeug-Layer T1 und T2). Ein Klick auf eine Farbe der Palette legt die Auswahl auf diesen Layer.

Der Layer enthält **alle Lasereinstellungen**. Objekte, auch Bilder, haben nie eine eigene Geschwindigkeit oder Leistung: Soll etwas anders gelasert werden, kommt es auf einen anderen Layer. So ist ein Layer ein Arbeitsgang des Jobs, und für alles darauf gelten dieselben Einstellungen.

Das Fenster **Schnitte / Layer** listet die verwendeten Layer mit Modus, Geschwindigkeit, Leistung, Air Assist und Ausgabe. Die Werte lassen sich direkt in der Tabelle ändern; durch Ziehen der Zeilen änderst du die Reihenfolge, in der die Layer gelasert werden.

## Modi

| Modus | Was passiert |
|---|---|
| **Linie** | Der Laser fährt die Konturen ab: Schneiden und Ritzen. |
| **Füllen** | Geschlossene Formen werden Zeile für Zeile graviert (oder in Ringen beim konturfolgenden Füllen). Offene Linien werden übersprungen. |

Bilder können auf jedem Layer liegen. Die Tabelle zeigt dann „+ Bild“, und der Layer-Dialog bekommt einen Abschnitt **Bild** mit Zeilenabstand und Bildeinstellungen. Jedes Bild behält seinen eigenen Bildmodus (siehe [Bilder und Nachzeichnen](images.md)); Geschwindigkeit und Leistung kommen vom Layer.

## Werkzeug-Layer T1 und T2

T1 und T2 werden nie gelasert. Nutze sie für Konstruktionslinien, den Umriss eines Werkstücks, Kamerabilder zum Nachzeichnen oder den Pfad eines Textes auf Pfad, der nicht geschnitten werden soll.

## Ausgabe und Sichtbarkeit

- **Ausgabe** entscheidet, ob ein Layer überhaupt gelasert wird. Ausgeblendete Layer und Objekte werden trotzdem gelasert, wenn ihre Ausgabe an ist; KizamuBeam weist dich vor dem Job darauf hin.
- Im [Fenster Objekte](objects-pages.md) lassen sich einzelne Objekte auf **Nicht lasern** setzen: Sie bleiben (blass) sichtbar, werden aber nicht gelasert, nicht in den G-Code geschrieben und nicht geprüft.

## Schnitteinstellungen

Ein Doppelklick auf einen Layer (in der Tabelle oder in der Palette) öffnet seine **Layer-Einstellungen**. Die Tabs oben wechseln zwischen dem Layer und seinen [Sub-Layern](#sub-layer). Die Einstellungen sind in aufklappbare Abschnitte gegliedert: **Allgemein** (Name, Modus, Geschwindigkeit, Leistung, Durchgänge und Ausgabe), **Geometrie** (Kerf-Versatz und Fokuslage), **Linie** oder **Füllen**, **Bilder**, **Bildschnitt (optional)** und **Aussehen in 3D**. Welche Felder erscheinen, hängt vom Modus ab.

### Layer-Art {#layer-type}

**Art** sagt, was der Layer am Werkstück tut: **Schneiden**, **Gravieren** oder **Markieren**. **Automatisch** (die Vorgabe) entscheidet wie bisher aus Modus und Sub-Layern. Gravieren- und Markieren-Layer schneiden nie durch, auch nicht mit geschlossenen Formen: Die [3D-Ansicht](construction-3d.md#3d-view) graviert sie auf das Teil darunter, die Konstruktionsprüfung behandelt sie nicht als Schnitte, und das [Verschachteln](arranging.md) verschiebt sie zusammen mit dem Teil, auf dem sie liegen. Der G-Code ändert sich nicht. Die Art wird im Projekt und in Einträgen der Material-Bibliothek gespeichert.

### Für alle Modi

| Einstellung | Bedeutung |
|---|---|
| **Geschwindigkeit (mm/min)** | Vorschub bei eingeschaltetem Laser. |
| **Max. Leistung (%)** / **Min. Leistung (%)** | Die Leistung des Layers. Min. Leistung gilt, wo die Leistung abgesenkt wird: bei Leistungsrampen und für die hellsten Töne von Graustufenbildern. |
| **Durchgänge** | Wie oft der Layer wiederholt wird. |
| **Air Assist** | Schaltet die Luftunterstützung (M8 oder M7) für diesen Layer ein. |
| **Z-Versatz (mm)** und **Je Durchgang tiefer (mm)** | Nur mit motorisierter Z-Achse: den Fokus gegenüber der Starthöhe verschieben und mit jedem Durchgang tiefer gehen. |
| **Material** | Verknüpft den Layer mit einem Eintrag der Material-Bibliothek; wird auch von der 3D-Ansicht und der Passungs-Kalibrierung genutzt. |

### Linie

| Einstellung | Bedeutung |
|---|---|
| **Kerf-Versatz (mm)** | Verschiebt den Schnitt bei Außenkonturen nach außen und bei Löchern nach innen, damit Teile ihr Nennmaß behalten. Meist die halbe Schnittbreite. |
| **Stege** | Lässt kleine Brücken stehen, damit Teile nicht herausfallen: Anzahl je Form oder Abstand, Stegbreite, wahlweise ohne Innenformen. **Max. Stege je Form** und **Min. Stege je Form** begrenzen die Anzahl (0 = unbegrenzt). **Stegleistung (%)** über 0 schneidet die Stege mit verringerter Leistung, statt den Laser auszuschalten. **Stege entfernen** löscht die automatischen Stege dieses Layers. |
| **Perforation** | Schneidet eine bestimmte Länge und lässt dann eine Lücke, für Abreißkanten oder Falzlinien. |
| **Anschnitt / Auslauf** | Eine schräge Gerade oder ein Bogen in die Kontur hinein und aus ihr heraus, immer auf der Abfallseite, damit der Startpunkt keine Spur am Teil hinterlässt. |
| **Überschnitt (mm)** | Fährt über den Startpunkt hinaus, damit die Kontur sicher geschlossen ist. |
| **Leistungsrampe** | Senkt die Leistung zu Ecken hin (ab einer einstellbaren Richtungsänderung), um Brandflecken zu vermeiden, wahlweise auch am Anfang und Ende jedes Schnitts. |
| **Pause** | **Startpause** und **Endpause** (ms) vor und nach jedem Schnitt lassen den Kopf zur Ruhe kommen. Mit **Anstechen (Cut-Through)** feuert der Strahl während der Startpause mit der **Anstechleistung**, damit dickes Material sicher durchstochen wird. Smoothieware pausiert nur ohne Strahl, Ruida-Steuerungen pausieren nicht. |
| **Doppelte Linien** | Entfernt übereinanderliegende Linien vor dem Schneiden, damit nichts doppelt geschnitten wird. |

### Füllen

| Einstellung | Bedeutung |
|---|---|
| **Zeilenabstand (mm)** oder **Zeilen pro Zoll** | Abstand der Füll-Linien. |
| **Scanwinkel (°)** | Richtung der Linien: 0° waagerecht, 90° senkrecht. |
| **Kreuzschraffur** | Ein zweiter, um 90° gedrehter Durchgang. |
| **Bidirektional** | Lasert in beide Richtungen (schneller). |
| **Überfahrweg (%)** | Fährt mit ausgeschaltetem Laser über die Ränder hinaus, damit der Kopf beim Einschalten volle Geschwindigkeit hat. Vermeidet dunklere Ränder. |
| **Füllart** | **Zeilenweise**, **Kontur folgend** (Ringe, die der Kontur nach innen folgen) oder **Effekt** (siehe unten). |

#### Effektfüllung

Mit der Füllart **Effekt** folgt der Laser einem langen Pfad durch die Form, statt Zeile für Zeile zu fahren: einem **Labyrinth**, einer **raumfüllenden Kurve** (Hilbert oder Peano), einer **Spirale** (rund, eckig oder doppelt), **Wellen** (Sinus, Zickzack oder Rechteck) oder **Truchet-Bögen**. Mit weniger Leistung oder mehr Geschwindigkeit als bei einer flächigen Gravur entsteht eine sichtbare Struktur. Die Vorschau über den Feldern zeigt das Muster auf einer kleinen Beispielplatte im echten Zeilenabstand.

| Einstellung | Bedeutung |
|---|---|
| **Muster** | Der Pfad, dem der Laser folgt. Erweiterungen können weitere Muster mitbringen. |
| *Optionen des Musters* | Je nach Muster, zum Beispiel abgerundete Ecken beim Labyrinth oder Amplitude und Wellenlänge bei Wellen. |
| **Zufallswert** | Muster mit Zufall (Labyrinth, Truchet-Bögen) sehen für jeden Wert anders aus, für denselben Wert gleich. **Neu würfeln** wählt einen neuen. |
| **Leistungsvariation** | **Keine Variation**, **Rauschen** (Flecken der angegebenen Größe), **Puls entlang des Pfads** (schwach bis stark und zurück über die angegebene Strecke), **Ringe** um die Mitte oder **Verlauf** in eine Richtung. Die Leistung liegt dann zwischen **Min. Leistung** und **Max. Leistung** des Layers. |
| **Zeilenabstand** | Abstand benachbarter Linien des Musters. Zu groben und feinen Abständen siehe unten. |

Es gibt zwei Arten, die Effektfüllung zu nutzen:

- **Als sichtbares Muster** mit einem Zeilenabstand ab etwa **1 mm**. Das Muster ist als Zeichnung zu sehen; mit weniger Leistung als für eine flächige Gravur und einer Leistungsvariation bekommt es helle und dunkle Bereiche. Beispiel auf Sperrholz mit Diodenlaser: Labyrinth, 1 mm, Verlauf 30°, 10 % bis 30 % Leistung. Bei 10 % verschwinden die Linien dort fast, wähle das Minimum also etwas über der Leistung, bei der dein Material gerade zu färben beginnt.
- **Als Oberflächenstruktur** mit einem feinen Abstand von **0,1–0,2 mm**. Das Muster füllt die Fläche dann fast ganz, aber die vielen Richtungswechsel hinterlassen eine glänzende Oberfläche mit fühlbarer Struktur, anders als eine zeilenweise Gravur. Das dauert deutlich länger als ein grober Abstand.

Abstände dazwischen (um 0,5 mm) wirken eher verwaschen, weil benachbarte Linien zusammenwachsen.

Bei Lasern mit dynamischer Leistung (M4) folgt die Leistung der tatsächlichen Geschwindigkeit, deshalb wirkt eine Leistungsvariation zuverlässiger als eine andere Geschwindigkeit. Fehlt ein Muster (eine Erweiterung wurde entfernt), wird der Layer zeilenweise graviert, und der Job weist darauf hin.

**Standardwerte** setzt die Felder auf die Vorgaben des gewählten Modus zurück.

### Bilder und Bildschnitt {#images-and-image-cut}

Liegen Bilder auf dem Layer, zeigt der Abschnitt **Bilder** die Rastereinstellungen des Layers und einen Knopf **Bild anpassen …**. Unter **Bildschnitt (optional)** kann der Layer seine Bilder nach dem Gravieren auch ausschneiden, mit eigenen Linien-Einstellungen: Erst werden alle Bilder des Layers graviert, dann alle ihre Konturen geschnitten. Jedes Bild wird entlang seiner sichtbaren Begrenzung geschnitten oder entlang einer geschlossenen Form, die du ihm mit **Bildschnitt-Kontur zuweisen** im Kontextmenü zuweist (Bild und Form auswählen). Siehe [Bilder und Nachzeichnen](images.md#editing-images).

## Sub-Layer

**+ Sub-Layer** fügt weitere Arbeitsgänge auf denselben Formen hinzu, jeder mit eigenem Modus, eigener Geschwindigkeit, Leistung, Durchgängen und Einstellungen. Klassisch ist „erst füllen, dann die Kontur schneiden“ auf einem einzigen Layer. Sub-Layer laufen nach dem Layer selbst und lassen sich einzeln abschalten.

## Aussehen in 3D

**Aussehen in 3D** legt fest, wie die Teile des Layers in der [3D-Ansicht](construction-3d.md) aussehen: 21 Materialien von Sperrholz über Schiefer und Acryl bis eloxiertem Aluminium, jeweils mit optionaler eigener Farbe.

## Material-Bibliothek

Das Fenster **Material** speichert bewährte Einstellungen je Material und Dicke und überträgt sie mit einem Klick auf einen Layer. Siehe [Materialien und Tests](materials-tests.md).

## Layer-Vorgaben

Das Zahnrad rechts in der Knopfleiste von **Schnitte / Layer** (auch unter **Bearbeiten → Einstellungen … → Arbeitsfläche und Fangen**) öffnet die **Layer-Vorgaben**: mit welchen Einstellungen jeder Layer 00–29 beginnt.

- **Kategorien**: *Schneiden*, *Gravieren* und *Markieren* sind eingebaut (zurücksetzen ja, löschen nein); eigene legst du mit **Neu** oder **Duplizieren** an. Jede Kategorie hat eine Art, einen Modus (Linie, Füllen oder Füllen + Linie als Sub-Layer), Geschwindigkeit, Leistung, Durchgänge und die übrigen allgemeinen Einstellungen. **Vom aktiven Layer** und **Aus der Bibliothek** übernehmen alle Einstellungen auf einmal, auch Haltestege, Perforation und Füllart.
- **Layer**: für jeden Layer 00–29 eine Kategorie wählen. Mit **Auf neue Projekte anwenden** beginnt jedes neue Projekt (Neu, neuer Reiter, Schließen des letzten Reiters, erster Start) mit diesen Layern. Geöffnete Dateien ändern sich nie.
- **Auf dieses Projekt anwenden** setzt die Layer des offenen Projekts als ein Undo-Schritt auf ihre Kategorien und nennt die geänderten benutzten Layer. Ein Layer, dessen Werte sich ändern, bekommt wieder seinen Standardnamen (C03) und verliert die Verbindung zum Bibliothekseintrag. Layer mit Bildern bleiben, wie sie sind.

Die Vorgaben werden mit deinen Einstellungen gespeichert, nicht im Projekt, und mit **Einstellungen übertragen** mitgenommen.
