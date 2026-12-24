---
sidebar_position: 4
title: Text and codes
description: Write text with any font, put text on a path, use variable text and serial numbers, and create QR codes and barcodes.
---

# Text and codes

## Writing text

Choose the **Text** tool (Ctrl+T) and click on the workspace to start typing. Drag a box instead of clicking to get a text box with word wrap. Click an existing text to edit it.

The **text toolbar** below the numeric edits toolbar holds all text options: font, height, bold, italic, upper case, letter and line spacing, alignment, maximum width and height, weld, text on path and variable text.

| Option | What it does |
|---|---|
| **Weld** | Merges overlapping letters into one outline, for script fonts or tight letter spacing. |
| **Centerline** | Draws every letter along the middle of its strokes, so any font works like a single-line font (see below). |
| **Bold offset** | Thickens the outlines of the selected text while keeping it editable. Enter the offset per edge in millimetres or as a percentage of the font size. It works with the Bold font style; set it to `0` to turn it off. Switching the unit converts each selected text with its own font size, so the geometry stays the same. |
| **Wrap** / **Max width** | Breaks lines at word boundaries at the box width; the box grows downward. Dragging the side handles reflows the text. |
| **Max. height** | Scales a block that gets too tall down evenly. |
| **Shrink** | Scales a text that is too wide down instead of condensing it. |
| **Right to left** | Writes Hebrew or Arabic text from right to left (best effort). |

Text stays editable. **Convert to Path** (Ctrl+Shift+C) turns it into its real font outlines, for example before node editing.

## Fonts

All fonts installed on your computer can be used. **File → Fonts …** (or **More fonts …** at the end of the font list) opens the font manager:

- Search all Google Fonts with a live preview of your own sample text, filter by kind and sort by popularity or name.
- **Install** downloads the font into KizamuBeam, so it works offline and without installing it in the system. **Use** applies it to the selected text.
- Import your own TTF or OTF files the same way.
- Star a font to make it a favourite; favourites appear at the top of the font list.

When a project uses a font that is missing on this computer, KizamuBeam offers to download it from Google Fonts (or does so by itself, if **Edit → Settings → Extensions and fonts → Load missing fonts automatically** is on). Until the font is there, the text is drawn with Roboto and KizamuBeam says so: a warning in the text toolbar (a click opens the font manager), a marker in the Objects window and an entry in the design check. Texts that are not lasered stay quiet.

In the browser version, Chromium-based browsers can use the fonts installed on your computer after you allow it once; otherwise Roboto is used when converting text to paths.

The default font and size for new texts are set under **Edit → Settings → Appearance → Text tool**.

## Single-line fonts

Normal fonts are outlines: on a line layer the laser traces the edge of every letter, and a fill layer fills it in. **Single-line fonts** draw every stroke as one open line instead, so each stroke is lasered once. They are made for fine engraving with a line layer, for scoring, and for pens and drag knives.

KizamuBeam ships twelve of them, in every font list under **Single-line fonts** (also in the browser version, without installing anything): Relief SingleLine, Hershey Sans, Hershey Serif, Hershey Script, Hershey Gothic English, EMS Readability, EMS Nixish, EMS Tech, EMS Allure, EMS Felix, EMS Elfin and EMS Osmotron. They cover the Latin-1 letters including umlauts, ß and €.

- Put the text on a **Line** layer. On a fill layer nothing would be lasered; the design check warns about it.
- **Bold** picks the heavier cut where the family has one (Hershey Sans, Serif and Script); **Italic** picks the italic cut (Hershey Serif, EMS Readability, EMS Nixish) or slants the letters.
- **Bold offset** turns the lines into closed outlines of twice the offset in width, with round ends, for example to fill them.
- **Weld** has no effect, and PDF export writes these texts as paths.

**Any font as a single-line font:** turn on **Centerline** in the text toolbar. Every letter of the selected text is then drawn along the middle of its strokes, as with a single-line font, and stays editable. It works best with sans-serif fonts of regular weight; serifs become short stubs, and the dots of i, ä or a period become small rings. The first use of each letter takes a moment, after that it is instant.

The fonts are free to use, also for laser work you sell (SIL Open Font License; the Hershey fonts with a free licence of their own). **File → Fonts …** lists their licences.

## Text on a path

Select a text and a shape, then choose **Tools → Text Functions → Apply Path to Text** (or **On Path** in the text toolbar). The text follows the line, curve, rectangle, ellipse or polygon. In the text toolbar you set the offset along the curve, the distance from the curve and which side the text is on.

Text and shape stay linked: if you edit or move the shape, the text follows. The shape is lasered too, unless it is on a tool layer (T1/T2) or hidden. **Tools → Text Functions → Remove Path from Text** separates them again.

## Variable text and serial numbers

Variable text fills in placeholders when the job is created, for serial numbers, dates or names from a list. Turn on **Variable** in the text toolbar and use these placeholders:

| Placeholder | Becomes |
|---|---|
| `%#` | Serial number; `%4#` with leading zeros (`0042`) |
| `%d.%m.%Y`, `%H:%M` … | Date and time |
| `%0`, `%1` … or `%{Header}` | Column of a CSV file (comma, semicolon or tab separated) |

The **Variable Text** window (**Tools → Text Functions → Variable Text …**) sets the current number, start, end, step and whether it advances automatically after every job or saved G-code file. The number is also the row of the CSV file. Each object can have its own offset, so one page can hold several consecutive numbers.

**Bake Variable Text** turns the current content into fixed text.

For a whole series of pages from a table, see [Templates and library](templates-library.md#series-from-a-table).

## QR codes

Open **QR code** in the Toolbox (or search for it there). Double-click an existing QR code to edit it. A QR code can contain:

- text or a web address,
- Wi-Fi access data,
- a contact card (vCard).

Choose the error correction (L, M, Q, H) and the size in mm. **Negative Image** lasers the background including the quiet zone, for dark materials. The modules are merged into closed outlines, so put the code on a **Fill** layer to engrave it. Double-click a QR code to edit it.

## Barcodes

**Toolbox → Text and Data → Barcode** creates Code 128, EAN-13, EAN-8, UPC-A, Code 39 and ITF barcodes, with check digits where the format uses them. Set the width and bar height, show the human-readable text below the bars, and reduce the bar width to make up for the beam width. **Negative Image** lasers the gaps instead of the bars. The dialog warns when bars get too narrow for the laser.

QR codes and barcodes accept variable text and project parameters too, for example a serial number as Code 128.
