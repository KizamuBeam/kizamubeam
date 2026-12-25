// LightBurn device files (.lbdev / .lbzip): reading profiles and turning them into KizamuBeam devices
import { strict as assert } from 'node:assert';
import { strToU8, zipSync } from 'fflate';
import { firmwareFor, lbDeviceToPreset, lbzipDeviceFiles, parseLbdev, readLightBurnDevices } from '../src/lbdev';
import { newDevice } from '../src/gcode';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  console.log(`ok ${++passed} ${name}`);
}

// Shaped like the files laser makers publish; values made up for the test.
const LBDEV = JSON.stringify({
  DeviceList: [
    {
      Name: 'GRBL-M3',
      DisplayName: 'Diode 20W',
      Type: 'Serial',
      Width: 410,
      Height: 400.5,
      MirrorX: false,
      MirrorY: false,
      HomeOnStartup: true,
      Settings: {
        CommPort: 'COM4',
        BaudRate: 115200,
        S_Scale: 1000,
        StartGCode: 'M8',
        EndGCode: 'M9',
        AirAssistM7: true,
        EnableDTR: false,
        Macro0_Label: 'Focus',
        Macro0_Content: 'G0 Z10',
        Macro1_Label: 'none',
        Macro1_Content: 'M5\nG0 X0 Y0',
        Macro2_Label: 'Empty',
        Macro2_Content: '',
        Sim_RapidSpeed: 400,
        Sim_MaxAccelX: 3000,
        Sim_MaxAccelY: 2500,
      },
    },
    {
      Name: 'Ruida',
      DisplayName: 'CO2 60W',
      Type: 'Ethernet',
      Info: '192.168.1.100',
      Width: 600,
      Height: 400,
      MirrorX: true,
      MirrorY: true,
    },
    { Name: 'Trocen', DisplayName: 'Odd one', Type: 'USB', Width: 300, Height: 200, MirrorY: true },
    // LightBurn 2.x: macros as a list on the device (as in Creality's Falcon A1 Pro bundle)
    { Name: 'GRBL-LPC', DisplayName: 'LB2', Type: 'Serial', Width: 358, Height: 268, Macros: [{ Content: '$HZ1\n', Label: 'Auto Focus' }, { Content: '$HX\n$HY\n', Label: 'Home' }] },
  ],
});

test('reads every profile with its settings and macros', () => {
  const [diode, co2, odd] = parseLbdev(LBDEV);
  assert.equal(diode.name, 'Diode 20W');
  assert.equal(diode.driver, 'GRBL-M3');
  assert.equal(diode.width, 410);
  assert.equal(diode.height, 400.5);
  assert.equal(diode.port, 'COM4');
  assert.equal(diode.baud, 115200);
  assert.equal(diode.sMax, 1000);
  assert.equal(diode.airM7, true);
  assert.equal(diode.dtr, false);
  assert.deepEqual(diode.macros, [
    { label: 'Focus', gcode: 'G0 Z10' },
    { label: 'M5', gcode: 'M5\nG0 X0 Y0' },
  ]);
  assert.equal(co2.address, '192.168.1.100');
  assert.equal(co2.port, undefined);
  assert.equal(odd.mirrorY, true);
  assert.equal(diode.rapid, 24000, '400 mm/s');
  assert.equal(diode.accel, 2500);
  const lb2 = parseLbdev(LBDEV)[3];
  assert.deepEqual(lb2.macros, [
    { label: 'Auto Focus', gcode: '$HZ1' },
    { label: 'Home', gcode: '$HX\n$HY' },
  ]);
  assert.equal(lbDeviceToPreset(lb2).preset.macros?.length, 2);
});

test('rejects files that are not device files', () => {
  assert.throws(() => parseLbdev('not json'), /not a LightBurn device file/);
  assert.throws(() => parseLbdev('{"x":1}'), /no DeviceList/);
  assert.throws(() => parseLbdev('{"DeviceList":[]}'), /no devices/);
});

test('maps LightBurn drivers to firmwares', () => {
  assert.equal(firmwareFor('GRBL'), 'grbl');
  assert.equal(firmwareFor('GRBL-M3'), 'grbl');
  assert.equal(firmwareFor('grblHAL'), 'grblhal');
  assert.equal(firmwareFor('FluidNC'), 'fluidnc');
  assert.equal(firmwareFor('Smoothieware'), 'smoothie');
  assert.equal(firmwareFor('Marlin'), 'marlin');
  assert.equal(firmwareFor('Ruida'), 'ruida');
  assert.equal(firmwareFor('Trocen'), null);
});

test('turns profiles into devices', () => {
  const [diode, co2, odd] = parseLbdev(LBDEV).map(lbDeviceToPreset);
  assert.equal(newDevice(diode.preset).rapid, 24000);
  const d = newDevice(diode.preset);
  assert.deepEqual(diode.notes, []);
  assert.equal(d.fw, 'grbl');
  assert.equal(d.name, 'Diode 20W');
  assert.equal(d.bedW, 410);
  assert.equal(d.conn, 'serial');
  assert.equal(d.port, 'COM4');
  assert.equal(d.homeOnConnect, true);
  assert.equal(d.airCmd, 'M7');
  assert.equal(d.startScript, 'M8');
  assert.equal(d.macros?.length, 2);
  assert.equal(d.macros?.[0].name, 'Focus');

  const r = newDevice(co2.preset);
  assert.deepEqual(co2.notes, []);
  assert.equal(r.fw, 'ruida');
  assert.equal(r.conn, 'tcp');
  assert.equal(r.host, '192.168.1.100');
  assert.equal(r.ruidaOrigin, 'top-right', 'MirrorX + MirrorY = rear right');
  assert.equal(lbDeviceToPreset({ ...parseLbdev(LBDEV)[1], mirrorX: false, mirrorY: true }).preset.ruidaOrigin, 'top-left');

  assert.deepEqual(odd.notes, ['driver', 'origin']);
  assert.equal(odd.preset.fw, 'grbl');
  assert.equal(odd.preset.origin, 'top-left', 'MirrorY on a G-code controller = zero rear left (#681)');
  assert.equal(diode.preset.origin, undefined, 'no mirror = front left, nothing stored');
});

test('brings over the scanning offset table, switched off', () => {
  // Shaped like published device files with a filled table: `ReverseIntervals` on the device, Speed in mm/s, LineShift in mm.
  // `ScanOffsets` is the name in LightBurn's .lbso export; no device file with it is known, it is read as well.
  const file = (key: string, where: 'device' | 'settings') => {
    const rows = [
      { LineShift: 0.20000000298023224, Speed: 50, StartAdjust: 0 },
      { LineShift: 0.5, Speed: 200, StartAdjust: 0 },
      { LineShift: 99, Speed: 300, StartAdjust: 0 },
      { LineShift: 0.3, Speed: 0, StartAdjust: 0 },
      'x',
    ];
    const dev = { Name: 'Ruida', DisplayName: 'CO2', Type: 'Serial', Width: 1300, Height: 900, ReverseIntervalCompensation: true, Settings: {} as Record<string, unknown> } as Record<string, unknown>;
    if (where === 'device') dev[key] = rows;
    else (dev.Settings as Record<string, unknown>)[key] = rows;
    return JSON.stringify({ DeviceList: [dev] });
  };
  for (const [key, where] of [['ReverseIntervals', 'device'], ['ScanOffsets', 'device'], ['ScanOffsets', 'settings']] as const) {
    const lb = parseLbdev(file(key, where))[0];
    assert.deepEqual(lb.scanOffsets, [{ speed: 3000, offset: 0.20000000298023224 }, { speed: 12000, offset: 0.5 }], `${key} (${where}): mm/s → mm/min, rows out of range dropped`);
    const { preset, notes } = lbDeviceToPreset(lb);
    assert.deepEqual(notes, ['scanOffset']);
    const d = newDevice(preset);
    assert.equal(d.scanOffset?.enabled, false, 'never switched on by the import');
    assert.equal(d.scanOffset?.rows.length, 2);
  }
  const many = JSON.stringify({ DeviceList: [{ Name: 'GRBL', ReverseIntervals: Array.from({ length: 80 }, (_, i) => ({ Speed: i + 1, LineShift: 0.1 })) }] });
  assert.equal(parseLbdev(many)[0].scanOffsets.length, 50);
  assert.equal(lbDeviceToPreset(parseLbdev(LBDEV)[0]).preset.scanOffset, undefined, 'no table in the file = nothing set');
});

test('reads device files from an .lbzip bundle', () => {
  const zip = zipSync({
    'LightBurnSoftware.json': strToU8('{"Version":"1.7"}'),
    'Devices/Maker.lbdev': strToU8(LBDEV),
  });
  assert.deepEqual(lbzipDeviceFiles(zip).map(([n]) => n), ['Devices/Maker.lbdev']);
  assert.equal(readLightBurnDevices('maker.LBZIP', zip).length, 4);
  assert.equal(readLightBurnDevices('maker.lbdev', strToU8(LBDEV)).length, 4);
  assert.throws(() => lbzipDeviceFiles(zipSync({ 'a.txt': strToU8('x') })), /no device files/);
  assert.throws(() => lbzipDeviceFiles(strToU8('nope')), /not a LightBurn bundle/);
});

console.log(`${passed} tests passed`);
