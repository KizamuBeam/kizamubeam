---
sidebar_position: 19
title: Treiber-Plugins
description: Eine Lasersteuerung anbinden, die KizamuBeam nicht von Haus aus kennt, mit einem Treiber-Plugin aus einer Erweiterung.
---

# Treiber-Plugins

KizamuBeam spricht von sich aus mit FluidNC, GRBL, grblHAL, Marlin, Smoothieware, xTool über USB und Ruida-Steuerungen (siehe [Maschinenkompatibilität](../reference/machine-compatibility.md)). Ein **Treiber-Plugin** bindet eine weitere Steuerung an, ohne dass es eine neue Version der App braucht. Es kommt als [Erweiterung](../extensions/index.md) (`.kzp`-Datei), aus dem Katalog oder direkt von der Person, die es geschrieben hat.

Der Treiber übersetzt nur: Er macht aus den Befehlen und Jobs von KizamuBeam die Bytes, die die Steuerung versteht, und aus ihren Antworten wieder Status und Position. Alles, was dich und die Maschine schützt, bleibt in KizamuBeam selbst: die Verbindung, **Stopp**, die Prüfung der Arbeitsfläche und die Lasersperre.

## Ein Gerät mit Treiber einrichten

1. Installiere die Erweiterung mit dem Treiber: **Datei → Erweiterungen …**, dann im Katalog **Installieren** oder **Installieren …** mit einer `.kzp`-Datei.
2. Öffne **Laser → Gerät → Geräteeinstellungen …** (oder lege zuerst ein neues Gerät an).
3. Stelle **Firmware** auf **Treiber-Plugin**.
4. Wähle unter **Treiber** den Treiber. Die Liste zeigt alle installierten Treiber mit dem Namen ihrer Erweiterung. Bei der Wahl trägt der Treiber seine übliche **Baudrate** und seinen **Netzwerk-Port** ein.
5. Wähle die Verbindung: eine serielle Schnittstelle (USB), **USB (direkt, Treiber-Plugin)** für Steuerungen ohne serielle Schnittstelle (siehe unten) oder **Netzwerk** mit der Adresse der Steuerung. Ob übers Netzwerk TCP oder UDP benutzt wird, bestimmt der Treiber.
6. Hat der Treiber eigene Einstellungen (zum Beispiel die Ecke, in der der Maschinen-Nullpunkt liegt), erscheinen sie unter dem Port. Sie werden mit diesem Gerät gespeichert.
7. Prüfe die Arbeitsfläche und verbinde dann im Fenster Laser.

Für eine Steuerung im Netzwerk geht es kürzer, wenn ihr Treiber eine Erkennungsabfrage mitbringt: **Laser im Netzwerk suchen** (siehe [Laser verbinden](../getting-started/connect-laser.md)) fragt auch mit installierten Treibern und mit Treibern aus dem Katalog und legt das Gerät mit Treiber, Adresse und Port an. Ein noch nicht installierter Treiber wird vorher nach der üblichen Rückfrage installiert.

Der Hinweis unten im Treiber-Abschnitt sagt, woher der Treiber stammt und ob der Laser feuern darf.

Meldet das Gerät, dass der Treiber nicht installiert oder ausgeschaltet ist, installiere seine Erweiterung unter **Datei → Erweiterungen …** wieder oder schalte sie ein. Das Gerät behält seine Einstellungen so lange.

## USB-Geräte ohne serielle Schnittstelle

Manche Steuerungen, zum Beispiel die Karten vieler Galvo-Markierlaser, erscheinen nicht als serielle Schnittstelle. Ein Treiber für sie spricht das USB-Gerät direkt an. Bei so einem Treiber bietet **Anschluss** die Wahl **USB (direkt, Treiber-Plugin)**, und das Laser-Fenster listet die angeschlossenen Geräte, die der Treiber unterstützt, mit Namen auf.

- **USB-Gerät** in den Geräteeinstellungen bleibt leer, dann nimmt KizamuBeam das erste angeschlossene Gerät, das der Treiber unterstützt. Bei mehreren gleichen Geräten wähle eines mit **Suchen …**: Es wird mit seiner Seriennummer gespeichert.
- **Windows:** Das Gerät braucht den WinUSB-Treiber. Installiere ihn einmal mit [Zadig](https://zadig.akeo.ie/) (Gerät wählen, dann *WinUSB*). Solange der Treiber des Herstellers dafür installiert ist (zum Beispiel der von EZCAD), kann KizamuBeam das Gerät nicht öffnen; nach dem Wechsel auf WinUSB kann es die Software des Herstellers nicht mehr, bis du deren Treiber zurückspielst.
- **Linux:** Normale Benutzer dürfen USB-Geräte oft nicht öffnen. Lege eine udev-Regel mit Hersteller- und Produktnummer des Geräts an (stehen in den Geräteeinstellungen), zum Beispiel `/etc/udev/rules.d/70-kizamubeam.rules` mit `SUBSYSTEM=="usb", ATTR{idVendor}=="9588", ATTR{idProduct}=="9899", MODE="0666"`, führe dann `sudo udevadm control --reload` aus und stecke das Gerät neu ein.
- **macOS** braucht keine Einrichtung. Schließe andere Programme, die das Gerät benutzen.
- Direktes USB gibt es nur in der Desktop-App, nicht in KizamuBeam Mobile.

## Die Lasersperre

Ein Treiber aus dem signierten Katalog darf den Laser sofort einschalten; der Gerätedialog zeigt **Aus dem signierten Katalog: Der Laser ist freigegeben**. Ausnahme: Treiber, die als **experimentell** markiert sind, wurden noch nicht an einer echten Maschine getestet. Sie starten wie ein Treiber aus einer Datei ohne Laser, auch aus dem Katalog.

Jeder andere Treiber, etwa einer, der aus einer Datei installiert wurde, startet **ohne Laser**. Du kannst verbinden, den Status lesen, joggen, verfahren, referenzieren und rahmen (Rahmen laufen immer ohne Laser), aber jeder Job mit Laserleistung wird abgelehnt. So kannst du prüfen, ob der Treiber den Kopf an die richtigen Stellen fährt, bevor er irgendetwas brennen kann.

Wenn du dem Treiber vertraust:

1. Hake in den Geräteeinstellungen **Laser freigeben** an.
2. Lies die Warnung und bestätige sie.

Die Freigabe gilt nur für dieses eine Gerät. Sie wird zurückgesetzt, wenn du einen anderen Treiber wählst, und nie aus einer Gerätevorlage oder Erweiterung übernommen, eine heruntergeladene Datei kann den Laser also nicht für dich freigeben.

## Was mit einem Treiber geht

Was ein Treiber kann, hängt von der Steuerung und vom Treiber ab. KizamuBeam bietet nur an, was der Treiber als unterstützt meldet:

- **Verbinden** und **Status** mit Position (der Kopf auf der Arbeitsfläche), **Joggen**, **an eine Position fahren**, **Referenzfahrt**, **Pause** und **Weiter**.
- **Rahmen** und **Kontur-Rahmen**, Ecke für Ecke und ohne Laser. Manche Treiber lassen die Steuerung den Rahmen selbst fahren, zum Beispiel mit dem roten Zielstrahl eines Galvo-Lasers oder der Vorschau eines LaserPecker.
- Einen Job **starten**. KizamuBeam prüft ihn zuerst gegen die Arbeitsfläche, übergibt ihn dann dem Treiber und beobachtet den Status, bis die Steuerung fertig ist. Einige Steuerungen melden gar keinen Status (zum Beispiel NewlyDraw-Karten): Dann gilt der Job nach der Zeit als fertig, die der Treiber für ihn schätzt. **Stopp** funktioniert trotzdem.
- **Job als Datei speichern**: Kann der Treiber Jobs kodieren, zeigt der Knopf **Speichern** im Fenster Laser statt „G-Code“ den Dateityp der Steuerung und schreibt eine Datei, die du auf den USB-Stick der Steuerung kopieren oder in ihrer eigenen Software laden kannst.

Mit Treibern nicht verfügbar:

- **Testfeuer**: Für Treiber gibt es keinen Feuerbefehl.
- **Makros**, eigener G-Code im Laser-Ablauf und G-Code in der Konsole: Die Steuerung spricht kein G-Code. KizamuBeam überspringt sie mit einem Hinweis.
- **Starten ab → Benutzer-Ursprung** verhält sich derzeit wie **Aktuelle Position**: Der Kopf fährt vor dem Job nicht zum Benutzer-Ursprung.

Der Treiber läuft in der Maschinenverbindung von KizamuBeam und funktioniert deshalb auch, wenn du den Laser [über einen anderen Computer](remote-control.md) steuerst; installiere ihn auf dem Computer, an dem der Laser hängt.

## Stopp

**Stopp** geht nie über den Treiber. KizamuBeam sendet eine feste Bytefolge, die der Treiber vorab angegeben hat, direkt an die Steuerung. Das klappt auch, wenn der Treiber hängt, abgestürzt ist oder zu lange braucht. Meldet ein Treiber während eines Jobs einen Fehler oder antwortet die Steuerung nicht mehr, sendet KizamuBeam die Stoppfolge und beendet den Job.

Stopp wird einmal gesendet. Wie bei jedem Laser gilt: Halte den Not-Aus der Maschine in Reichweite.

## Vor dem ersten Job

Ein Treiber von jemand anderem ist meist nur an dessen Maschine getestet. Bevor du den Laser freigibst:

1. Verbinde und prüfe, ob Status und Kopfposition in KizamuBeam zur Maschine passen.
2. Jogge in alle vier Richtungen und prüfe die Richtungen.
3. Lass für ein kleines Motiv in jeder Ecke der Arbeitsfläche **Rahmen** laufen und prüfe, ob der Kopf innerhalb des Betts bleibt.
4. Kann der Treiber Jobdateien speichern, speichere einen kleinen Job und öffne ihn, wenn möglich, in der Software der Steuerung.

Gib dann den Laser frei und mache einen kleinen Test mit wenig Leistung, bei geschlossenem Deckel, mit Schutzbrille und laufender Absaugung, und bleib an der Maschine.

Einen Treiber kannst du auch ohne Laser ausprobieren: Die [virtuelle Maschine](virtual-machine.md) ahmt einige Steuerungen nach, zum Beispiel Ruida.

## Fehlersuche

| Problem | Was tun |
|---|---|
| **Treiber-Plugin** bietet keinen Treiber an | Es ist kein Treiber installiert, oder seine Erweiterung ist ausgeschaltet. Sieh unter **Datei → Erweiterungen …** nach. |
| **USB: kein passendes Gerät gefunden** | Das Gerät ist aus, nicht eingesteckt oder wird vom Treiber nicht unterstützt. Unter Windows auch prüfen, ob es den WinUSB-Treiber nutzt (siehe oben). |
| Ein USB-Gerät lässt sich nicht öffnen | Windows: WinUSB mit Zadig installieren. Linux: udev-Regel anlegen. Überall: Software des Herstellers schließen. |
| Die Verbindung wird sofort abgelehnt | Falscher Port, falsche Baudrate oder Adresse, oder ein anderes Programm belegt den Port. Schließe die Software des Herstellers und prüfe die vom Treiber vorgeschlagenen Werte. |
| Verbunden, aber keine Position | Der Treiber liest keinen Status, oder die Steuerung antwortet nicht. Ohne Status weiß KizamuBeam nicht, wann ein Job fertig ist. Frag den Autor des Treibers. |
| Ein Job wird abgelehnt, weil der Laser gesperrt ist | Der Treiber stammt nicht aus dem signierten Katalog. Gib den Laser in den Geräteeinstellungen frei (siehe oben). |
| Ein Job wird abgelehnt, weil er außerhalb der Arbeitsfläche liegt | Schieb das Motiv aufs Bett, oder prüfe die Arbeitsfläche und die Nullpunkt-Einstellung des Treibers. |
| Ein Treiber-Fehler in der Konsole | Der Treiber ist gescheitert oder hat zu lange gebraucht. Notiere, was du getan hast, und melde es dem Autor zusammen mit dem Konsolentext. |
| Der Job bricht ab, weil die Steuerung nicht bestätigt | Die Steuerung hat die Daten nicht rechtzeitig bestätigt: Prüfe Kabel oder Netzwerk und versuche es erneut. |

Probleme mit einem Treiber gehen zuerst an seinen Autor; die Details der Erweiterung unter **Datei → Erweiterungen …** zeigen, woher sie stammt.

## Einen Treiber schreiben

Treiber werden in JavaScript/TypeScript oder Rust (WebAssembly) geschrieben. Der [Leitfaden für Treiber-Plugins](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/driver-development.md) (englisch) erklärt, wie man einen schreibt, testet und veröffentlicht, die [Entwicklerdoku](https://github.com/KizamuBeam/kizamubeam/blob/main/docs/driver-plugins.md) beschreibt den genauen Vertrag.
