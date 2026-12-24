import './core-fixtures-env';
import { readFileSync, writeFileSync } from 'node:fs';
import opentype from 'opentype.js';
const { textToSubs } = await import('../src/fonts');
const files = ['dejavu/DejaVuSans.ttf','dejavu/DejaVuSans-Bold.ttf','liberation/LiberationSerif-Regular.ttf','liberation/LiberationSans-Italic.ttf'];
let y = 12, body = '';
const toD = (subs: any[], oy: number, col: string, w: number) => { let d=''; for (const sp of subs) { const N=sp.nodes.length; const seg=(p:any,n:any)=>{const c1=p.cout??p, c2=n.cin??n; return `C${(c1.x+3).toFixed(2)} ${(c1.y+oy).toFixed(2)} ${(c2.x+3).toFixed(2)} ${(c2.y+oy).toFixed(2)} ${(n.x+3).toFixed(2)} ${(n.y+oy).toFixed(2)}`;};
  d+=`M${(sp.nodes[0].x+3).toFixed(2)} ${(sp.nodes[0].y+oy).toFixed(2)}`; for(let k=1;k<N;k++) d+=seg(sp.nodes[k-1],sp.nodes[k]); if (sp.closed) d+=seg(sp.nodes[N-1],sp.nodes[0])+'Z'; }
  return `<path d="${d}" stroke="${col}" stroke-width="${w}"/>`; };
let tm = 0;
for (const f of files) {
  const b = readFileSync('/usr/share/fonts/truetype/'+f); const font = opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset+b.byteLength));
  const tx: any = { kind:'text', text: 'Grüße aus Köln! 1234 € gefräst', font: 'x', size: 10, align:'left', hSpace:0, vSpace:0, bold:false, italic:false };
  body += toD(textToSubs(tx, font), y, '#bbb', 0.08);
  const t0 = performance.now(); const c = textToSubs({ ...tx, centerline: true }, font); tm += performance.now()-t0;
  body += toD(c, y, '#c00', 0.25); y += 13;
}
console.log('ms', tm.toFixed(0));
writeFileSync('/tmp/spec/cl.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="${Math.round(y*1800/180)}" viewBox="0 0 180 ${y}"><rect width="100%" height="100%" fill="#fff"/><g fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`);
