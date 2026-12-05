---
sidebar_position: 2
title: The user interface
description: A tour of the KizamuBeam main window, its toolbars, windows and menus.
---

# The user interface

![KizamuBeam main window](/img/design-en.png)

## The main window at a glance

| Area | What you find there |
|---|---|
| **Menu bar** (top) | File, Edit, Tools, Arrange, Pages, Laser, View, Window and Help. |
| **Main toolbar** (below the menu) | New, open, save, import and export, undo, clipboard, zoom, 3D view, camera, device settings, design check, preview, grouping, isolation, mirroring and alignment. |
| **Numeric edits toolbar** | Position, size and rotation of the selection. Fields accept formulas with units, such as `100/3` or `2in`. The **mm/in** button at the end switches the displayed unit (also in the status bar and under Edit → Settings → General); numbers without a unit then count in that unit. With a text selected, the text toolbar appears with font, height and spacing. |
| **Tools toolbar** (left) | Select and edit nodes, draw lines, curves, rectangles, ellipses, polygons and text, button groups for Boolean operations (with the shape builder), contour (offset), path tools and arrays, relations and measuring, and at the end the **Toolbox** with all generators and special tools. A small ▾ next to a button opens the rest of its group. |
| **Project tabs** (above the workspace) | Several projects open at once, each with its own pages, selection and undo history. |
| **Workspace** (centre) | The laser bed of the selected device. Drag guides out of the rulers. |
| **Windows** (right) | Layers (Cuts), Objects and History; at the bottom right Laser, Move and Console. |
| **Palette** (bottom) | One colour per layer. Click a colour to put the selection on that layer. |
| **Status bar** (bottom) | Pointer position, size of the selection, snapping (“Snap”), grid (“Grid”) and the mm/in switch. |

The windows can be moved, docked, grouped as tabs and hidden. **Window** in the menu bar shows and hides them, and toolbars can be customized.

## Colour is the layer

Every object belongs to a layer, and every layer has a colour. The layer decides **how** the object is lasered: mode (line or fill), speed, power, passes and more. Objects never carry their own laser settings; to laser something differently, put it on another layer.

Double-click a layer in the layers window to open its cut settings.

## Selecting and moving

- Click selects an object, Shift+click adds to the selection.
- A marquee to the **right** selects objects that lie completely inside, a marquee to the **left** also selects objects it only touches.
- Click a selected object a second time to switch between scaling and rotating.
- Arrow keys move the selection by 1 mm (Shift 10 mm, Alt 0.1 mm).
- Space + drag, the middle mouse button or the mouse wheel move and zoom the view.

All shortcuts are listed under [Keyboard shortcuts](../reference/keyboard-shortcuts.md) and in the app with **F1**.

## Language and theme

- **View → Language**: English, German, Italian and more. The default follows your system.
- **View → Theme**, or the button at the far right of the toolbar: light or dark. The default follows your system.

## Settings

**Edit → Settings …** gathers all application preferences in one window with a search field: general, appearance, workspace and snapping, mouse and keyboard, machines and services, extensions and fonts.
