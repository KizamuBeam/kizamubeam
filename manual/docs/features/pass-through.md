---
sidebar_position: 15.5
title: Pass-through mode
description: Laser workpieces longer than the work area in sections, pushing the material on through the pass-through opening.
---

# Pass-through mode

Pass-through mode lasers a workpiece that is longer than the work area, for example a 500 × 1200 mm sign on a laser with 600 × 400 mm. The machine needs a pass-through opening (a slot in the front and back) or another way to feed the material. Start it from the **Toolbox → Laser and Calibration → Pass-through mode**.

The design is split into sections along the feed direction. Every section is lasered at the same place on the bed; in between you push the material on by exactly one section length.

## Setting up

1. Draw or import the whole design at full size. It may reach far beyond the bed.
2. Place the **start** of the design where the material begins on the bed, for example against the back edge.
3. In the dialog choose the **order** of the sections (top to bottom, bottom to top, left to right or right to left) and the **section length**. **Largest** uses everything from the start of the design to the end of the work area.
4. The dialog shows how many sections there are, a small sketch and anything that does not fit.

Pass-through mode needs **absolute coordinates** (the dialog offers to switch) and does not work with the rotary.

## Lasering

Each section has its own **Frame**, **Contour** and **Start** buttons. After a section is finished, push the material on by the section length in the direction the dialog names, and lay it straight against the guide again. Then run the next section.

Lines and fills are split exactly at the section borders: every piece of a line and every scan line is lasered in exactly one section, nothing twice and nothing left out.

## Registration crosses

Pushing by hand is rarely exact. With **registration crosses** switched on, KizamuBeam lasers two small crosses beside the design, a little before the trailing edge of each section. Choose a line layer with low power for them, so they only mark the material.

Before the next section, the dialog shows where the crosses should be after the push. For each cross, switch on the low-power laser dot, move the head onto the centre of the cross with the jog buttons and press **Apply**. With a calibrated camera you can instead press **Camera** and click the centre of the cross in the enlarged image. KizamuBeam then corrects the offset and the rotation of the next section. With only one measured cross it corrects the offset only.

The crosses need some room on the bed before the start of the design (after the push they lie there) and beside the design across the feed direction. If there is no room beside the design, the dialog warns that the crosses would land in the motif.

:::caution
The laser dot switches the laser on at standstill. Wear safety glasses and do not look into the beam.
:::
