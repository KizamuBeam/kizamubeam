// Maschinenausgabe: aus dem Dokument einen Job berechnen (Linien, Füllen, Bilder), G-Code schreiben,
// Laufzeit schätzen und Rahmenfahrten erzeugen. Alles in Maschinenkoordinaten (mm, Ursprung unten links, y nach oben).
// The code lives in src/gcode/, one module per stage (device → moves → order/kerf/scan/cutpath → job/build →
// estimate/output/frame). This file re-exports their public parts so './gcode' keeps working for the rest of the app.
export { DEFAULT_DEVICE, DEFAULT_ROTARY, FIRMWARES, LASER_TYPES, SCAN_OFFSET_MAX, SCAN_OFFSET_MAX_ROWS, fwLabel, liveStatus, loadDevices, machineZero, minObjectDiam, newDevice, noGcode, originFlip, originLabel, outAxis, pointerShift, posShift, rotaryCirc, rotaryOn, rotaryScale, saveDevices, scanOffsetAt, separateAxis, taperOn, toMachine } from './gcode/device';
export type { Device, DeviceStore, Firmware, FirmwareInfo, LaserModule, LaserType, Rotary, RotaryAxis, RuidaLaser, RuidaMagic, RuidaOrigin, ScanOffset, StartFrom } from './gcode/device';
export { jogHoldLines, jogHoldSupported, jogLines, jogToLines, machineMoves, moveLines, moveToLines, rotaryMoves, rotaryTestLines, zJogLines } from './gcode/rotary';
export { MOVE_CUT, MOVE_ENGRAVE, MOVE_TRAVEL, Moves, burns, checkBed, firstLaserMove, moveStartPoint, sameMoves, startHere } from './gcode/moves';
export type { BedCheck, Box, Job, JobInput } from './gcode/moves';
export { anchorOf, convexHull } from './gcode/geometry';
export type { Poly } from './gcode/geometry';
export { asciiComment, effOrderOf, isManualOrder, orderOfPreset, pauseLines, sharpestCorner } from './gcode/order';
export type { DirOrder, OrderOpts, OrderOverride } from './gcode/order';
export { addTabs, kerfOffset, kerfOffsetReport } from './gcode/kerf';
export type { KerfReport } from './gcode/kerf';
export { finishPosition, scanLines, whitespaceTravel } from './gcode/scan';
export type { FillRamp, FinishMode } from './gcode/scan';
export { cutPath, flattenSub, leadMarks, perforate, rampPath } from './gcode/cutpath';
export type { LeadMark, LineEntry } from './gcode/cutpath';
export { buildJob, imageCutIssueText } from './gcode/build';
export { estimate, formatDuration } from './gcode/estimate';
export type { Estimate } from './gcode/estimate';
export { META_PREFIX, driverJobInput, dwellInserts, dwellLines, gcodeFooter, gcodeInserts, gcodeLines, insertEffect, packMoves, prepareGCode, scriptLines, writeGCode, zInserts } from './gcode/output';
export type { DriverJobInput, DriverJobLayer, GCode, GCodeOrigin, PreparedGCode } from './gcode/output';
export { fireLines, frameGCode, pointerGCode } from './gcode/frame';
export { dwellSeconds } from './gcode/dwell';
export { sanitizeRuidaFilename } from './ruida';
