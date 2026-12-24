---
sidebar_position: 15.5
title: Durchschubmodus
description: Werkstücke, die länger als die Arbeitsfläche sind, in Abschnitten lasern und das Material durch die Durchschuböffnung weiterschieben.
---

# Durchschubmodus

Der Durchschubmodus lasert ein Werkstück, das länger als die Arbeitsfläche ist, zum Beispiel ein Schild 500 × 1200 mm auf einem Laser mit 600 × 400 mm. Die Maschine braucht eine Durchschuböffnung (einen Schlitz vorne und hinten) oder eine andere Materialzuführung. Aufruf über **Werkzeugkasten → Laser und Kalibrieren → Durchschubmodus**.

Das Design wird entlang der Vorschubrichtung in Abschnitte geteilt. Jeder Abschnitt wird an derselben Stelle des Betts gelasert; dazwischen schiebst du das Material um genau eine Abschnittslänge weiter.

## Einrichten

1. Das ganze Design in voller Größe zeichnen oder importieren. Es darf weit über das Bett hinausreichen.
2. Den **Anfang** des Designs dorthin legen, wo das Material auf dem Bett beginnt, zum Beispiel an der hinteren Kante.
3. Im Dialog die **Reihenfolge** der Abschnitte (von oben nach unten, von unten nach oben, von links nach rechts oder von rechts nach links) und die **Abschnittslänge** wählen. **Größte** nimmt alles vom Anfang des Designs bis zum Ende der Arbeitsfläche.
4. Der Dialog zeigt, wie viele Abschnitte es gibt, eine kleine Skizze und alles, was nicht passt.

Der Durchschubmodus braucht **absolute Koordinaten** (der Dialog bietet die Umstellung an) und geht nicht mit Drehachse.

## Lasern

Jeder Abschnitt hat eigene Knöpfe **Rahmen**, **Kontur** und **Starten**. Ist ein Abschnitt fertig, das Material um die Abschnittslänge in die genannte Richtung weiterschieben und wieder gerade an die Führung legen. Dann den nächsten Abschnitt starten.

Linien und Füllungen werden genau an den Abschnittsgrenzen geteilt: Jedes Linienstück und jede Scanzeile wird in genau einem Abschnitt gelasert, nichts doppelt und nichts fehlt.

## Passerkreuze

Von Hand schiebt man selten genau. Mit eingeschalteten **Passerkreuzen** lasert KizamuBeam zwei kleine Kreuze neben dem Design, kurz vor der hinteren Kante jedes Abschnitts. Dafür einen Linien-Layer mit wenig Leistung wählen, damit sie das Material nur markieren.

Vor dem nächsten Abschnitt zeigt der Dialog, wo die Kreuze nach dem Weiterschieben liegen sollten. Für jedes Kreuz den schwachen Laserpunkt einschalten, den Kopf mit den Pfeilknöpfen auf die Mitte des Kreuzes fahren und **Übernehmen** drücken. Mit kalibrierter Kamera geht es auch mit **Kamera**: die Mitte des Kreuzes im vergrößerten Bild anklicken. KizamuBeam gleicht dann Versatz und Drehung des nächsten Abschnitts aus. Mit nur einem eingemessenen Kreuz wird nur der Versatz ausgeglichen.

Die Kreuze brauchen etwas Platz auf dem Bett vor dem Anfang des Designs (dort liegen sie nach dem Weiterschieben) und neben dem Design quer zur Vorschubrichtung. Ist neben dem Design kein Platz, warnt der Dialog, dass die Kreuze im Motiv landen.

:::caution
Der Laserpunkt schaltet den Laser im Stand ein. Schutzbrille tragen und nicht in den Strahl sehen.
:::
