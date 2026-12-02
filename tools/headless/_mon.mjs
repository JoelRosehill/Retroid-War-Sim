import { createServer } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import zlib from 'node:zlib';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
const server = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true, hmr: false },
  resolve: { alias: { 'pixi.js': resolve(here, 'pixi-stub.js') } } });
let TBL=null; function crc32(b){if(!TBL){TBL=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;TBL[n]=c;}}let c=-1;for(const x of b)c=TBL[(c^x)&255]^(c>>>8);return c^-1;}
function png(w,h,rgba){const raw=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++){raw[y*(w*4+1)]=0;Buffer.from(rgba.buffer,y*w*4,w*4).copy(raw,y*(w*4+1)+1);}
const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const b=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(b)>>>0);return Buffer.concat([l,b,c]);};
const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=6;
return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);}
try {
  const { drawFallenTitan, drawVehicleHull } = await server.ssrLoadModule('/src/render/sprites/units.ts');
  const { teamRamp } = await server.ssrLoadModule('/src/render/Palette.ts');
  const { defOf } = await server.ssrLoadModule('/src/data/registry.ts');
  const ramp = teamRamp(0x2f6fb5, 0x8fc6ff);
  const v = defOf('mechWalker').visual;
  const rows = [
    [0,1,2,3,4,5,6,7].map(f => drawFallenTitan(v, ramp, f, 1)),
    [0, 0.3, 0.6, 0.85, 1].map(o => drawFallenTitan(v, ramp, 1, o)),
    [0,1,2,3,4,5,6,7].map(f => drawVehicleHull(v, ramp, f)),
  ];
  const S=5, PAD=2, fw=64, fh=48;
  const W=(fw+PAD)*8*S, H=(fh+PAD)*rows.length*S;
  const out=new Uint8ClampedArray(W*H*4);
  for(let i=0;i<W*H;i++){out[i*4]=12;out[i*4+1]=14;out[i*4+2]=18;out[i*4+3]=255;}
  rows.forEach((row,r)=>row.forEach((px,c)=>{
    for(let y=0;y<px.height;y++)for(let x=0;x<px.width;x++){
      const si=(y*px.width+x)*4; if(px.data[si+3]===0)continue;
      for(let dy=0;dy<S;dy++)for(let dx=0;dx<S;dx++){
        const ox=((c*(fw+PAD))+x)*S+dx, oy=((r*(fh+PAD))+y)*S+dy;
        if(ox>=W||oy>=H)continue;
        const d=(oy*W+ox)*4; out[d]=px.data[si];out[d+1]=px.data[si+1];out[d+2]=px.data[si+2];out[d+3]=255;
      }}}));
  writeFileSync(process.env.OUT, png(W,H,out));
  console.log(`${W}x${H}`);
} finally { await server.close(); }
