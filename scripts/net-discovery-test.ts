// Tests for "Find lasers on the network": merging scan answers into candidates and devices. Run: npm run test:net-discovery
import './core-fixtures-env';
import { strict as assert } from 'node:assert';
import { newDevice } from '../src/gcode';
import { candidateName, candidatePatch, knownDevice, mergeHits, NetHit } from '../src/netDiscovery';

let failed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${(e as Error).stack}`);
  }
}

const ESP800 = 'FW version: FluidNC v3.7.8 (wifi) # FW target:grbl-embedded  # FW HW:Direct SD  # primary sd:/sd # secondary sd:none  # authentication:no # webcommunication: Sync: 81 # hostname:e6pro # axis:3';
const fluidTelnet: NetHit = {
  host: '192.168.178.48', port: 23, kind: 'telnet',
  reply: "Grbl 3.7 [FluidNC v3.7.8 (wifi) '$' for help]\r\n<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\n[VER:3.7 FluidNC v3.7.8:]\r\nok\r\n$30=1000\r\n$130=365.000\r\n$131=305.000\r\nok\r\n",
};
const fluidHttp: NetHit = { host: '192.168.178.48', port: 80, kind: 'http', reply: ESP800 };
const grblhal: NetHit = {
  host: '192.168.178.7', port: 23, kind: 'telnet',
  reply: "GrblHAL 1.1f ['$' or '$HELP' for help]\r\n<Run|MPos:10.000,20.000,0.000|FS:1000,500>\r\n",
};
const ruida: NetHit = { host: '192.168.178.120', port: 50200, kind: 'ruida', reply: '', card: 0x65456545, cardName: 'RDC6445G', magic: 0x88, bed: [900, 600] };

test('Telnet and web answers of one FluidNC become one candidate', () => {
  const c = mergeHits([fluidHttp, fluidTelnet]);
  assert.equal(c.length, 1);
  assert.deepEqual(
    { fw: c[0].fw, version: c[0].version, hostname: c[0].hostname, tcp: c[0].tcpPort, http: c[0].httpPort, bed: c[0].bed, sMax: c[0].sMax, state: c[0].state },
    { fw: 'fluidnc', version: 'FluidNC v3.7.8', hostname: 'e6pro', tcp: 23, http: 80, bed: { w: 365, h: 305 }, sMax: 1000, state: undefined },
  );
  assert.equal(candidateName(c[0]), 'e6pro');
});

test('web interface alone still gives FluidNC with the default Telnet port', () => {
  const [c] = mergeHits([fluidHttp]);
  assert.equal(c.fw, 'fluidnc');
  assert.equal(c.tcpPort, undefined);
  const p = candidatePatch(c);
  assert.equal(p.conn, 'tcp');
  assert.equal(newDevice(p).tcpPort, 23);
});

test('grblHAL while running: firmware and state, no work area', () => {
  const [c] = mergeHits([grblhal]);
  assert.equal(c.fw, 'grblhal');
  assert.equal(c.state, 'Run');
  assert.equal(c.bed, undefined);
  assert.match(candidateName(c), /^grblHAL .*\(192\.168\.178\.7\)$/);
});

test('plain GRBL from its status report only', () => {
  const [c] = mergeHits([{ host: '10.0.0.5', port: 8080, kind: 'telnet', reply: '<Alarm|MPos:0.000,0.000,0.000|FS:0,0>\r\n' }]);
  assert.equal(c.fw, 'grbl');
  assert.equal(c.state, 'Alarm');
  assert.equal(candidatePatch(c).tcpPort, 8080);
});

test('Ruida: card name, UDP port and bed size become the device', () => {
  const [c] = mergeHits([ruida]);
  const d = newDevice({ ...candidatePatch(c), name: candidateName(c) });
  assert.deepEqual(
    { fw: d.fw, conn: d.conn, host: d.host, port: d.ruidaPort, w: d.bedW, h: d.bedH, name: d.name, magic: d.ruidaMagic },
    { fw: 'ruida', conn: 'tcp', host: '192.168.178.120', port: 50200, w: 900, h: 600, name: 'RDC6445G (192.168.178.120)', magic: 'auto' },
  );
});

test('candidates are sorted by address', () => {
  const c = mergeHits([ruida, fluidTelnet, grblhal]);
  assert.deepEqual(c.map((x) => x.host), ['192.168.178.7', '192.168.178.48', '192.168.178.120']);
});

test('known devices by IP or FluidNC hostname, never a USB device', () => {
  const [c] = mergeHits([fluidHttp, fluidTelnet]);
  const usb = newDevice({ fw: 'fluidnc', conn: 'serial', host: '192.168.178.48' });
  const byName = newDevice({ fw: 'fluidnc', conn: 'ws', host: 'E6Pro.local' });
  const byIp = newDevice({ fw: 'grbl', conn: 'tcp', host: '192.168.178.48' });
  assert.equal(knownDevice(c, [usb]), undefined);
  assert.equal(knownDevice(c, [usb, byName]), byName);
  assert.equal(knownDevice(c, [byIp]), byIp);
  assert.equal(knownDevice(mergeHits([ruida])[0], [byIp, byName]), undefined);
});

if (failed) {
  console.log(`${failed} test(s) failed`);
  process.exit(1);
}
console.log('all net discovery tests passed');
