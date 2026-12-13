// 最小 PNG 编解码：解码非隔行的灰度、真彩、索引色（位深 ≤ 8），统一输出 RGBA；编码只写 8 位 RGBA。
import {inflateSync,deflateSync,crc32} from 'node:zlib'
export function decode(buf){
 if(buf.readUInt32BE(0)!==0x89504e47)throw Error('not png')
 let at=8,w,h,depth,type,palette,alpha,idat=[]
 while(at<buf.length){
  const n=buf.readUInt32BE(at),name=buf.toString('latin1',at+4,at+8),body=buf.subarray(at+8,at+8+n)
  if(name==='IHDR'){
   w=body.readUInt32BE(0);h=body.readUInt32BE(4);depth=body[8];type=body[9]
   if(depth>8||body[12])throw Error('unsupported png')
  }
  if(name==='PLTE')palette=body
  if(name==='tRNS')alpha=body
  if(name==='IDAT')idat.push(body)
  at+=12+n
 }
 const channels=[1,0,3,1,2,0,4][type],bpp=Math.max(1,channels*depth>>3),row=Math.ceil(w*channels*depth/8)
 const raw=inflateSync(Buffer.concat(idat)),line=new Uint8Array(row*h)
 for(let y=0;y<h;y++){
  const f=raw[y*(row+1)],src=y*(row+1)+1,dst=y*row
  for(let x=0;x<row;x++){
   const a=x>=bpp?line[dst+x-bpp]:0,b=y?line[dst+x-row]:0,c=x>=bpp&&y?line[dst+x-row-bpp]:0
   let p=0
   if(f===1)p=a
   else if(f===2)p=b
   else if(f===3)p=(a+b)>>1
   else if(f===4){const q=a+b-c,pa=Math.abs(q-a),pb=Math.abs(q-b),pc=Math.abs(q-c);p=pa<=pb&&pa<=pc?a:pb<=pc?b:c}
   line[dst+x]=raw[src+x]+p
  }
 }
 const data=new Uint8Array(w*h*4)
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const o=(y*w+x)*4,at=y*row
  const sample=k=>depth===8?line[at+x*channels+k]:(line[at+(x*depth>>3)]>>(8-depth-(x*depth&7)))&((1<<depth)-1)
  if(type===3){
   const i=sample(0)
   data.set([palette[i*3],palette[i*3+1],palette[i*3+2],alpha&&i<alpha.length?alpha[i]:255],o)
  }else if(type===0||type===4){
   const v=sample(0)*255/((1<<depth)-1)
   data.set([v,v,v,type===4?sample(1):alpha&&alpha[1]===sample(0)?0:255],o)
  }else data.set([sample(0),sample(1),sample(2),type===6?sample(3):alpha&&alpha[1]===sample(0)&&alpha[3]===sample(1)&&alpha[5]===sample(2)?0:255],o)
 }
 return {w,h,data}
}
export function encode({w,h,data}){
 const chunk=(type,body)=>{
  const out=Buffer.alloc(12+body.length)
  out.writeUInt32BE(body.length,0);out.write(type,4,'latin1');body.copy(out,8)
  out.writeUInt32BE(crc32(out.subarray(4,8+body.length)),8+body.length)
  return out
 }
 const head=Buffer.alloc(13)
 head.writeUInt32BE(w,0);head.writeUInt32BE(h,4);head[8]=8;head[9]=6
 const raw=Buffer.alloc(h*(w*4+1))
 for(let y=0;y<h;y++)Buffer.from(data.buffer,data.byteOffset+y*w*4,w*4).copy(raw,y*(w*4+1)+1)
 return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))])
}
