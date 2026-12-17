import * as T from 'three'
// 物品栏图标：用同一套模型和材质，在离屏画布上按游戏视角各渲染一张。
// 按界面像素的分辨率渲染，不做抗锯齿，再描一圈黑色轮廓，与场景里的描边一致。
// 画布大小固定，每张只画左下角那一块、只从显卡读一次像素，描边在内存里算：开局要连着画几百张，改画布大小和来回拷贝都很慢。
export function thumbnails(models,most=64){
 const canvas=document.createElement('canvas')
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:false}),gl=renderer.getContext()
 // 画面已经在走了，图标仍用开局时的材质和第 0 跳。
 const material=models.material.clone()
 material.defines={...models.material.defines}
 delete material.defines.LAB
 material.onBeforeCompile=sh=>{models.material.onBeforeCompile(sh);sh.uniforms.uTick={value:0}}
 const scene=new T.Scene(),camera=new T.OrthographicCamera(),mesh=new T.Mesh(undefined,material)
 const light=new T.DirectionalLight(0xfff4e0,2.3),v=new T.Vector3()
 renderer.setSize(most,most,false)
 light.position.set(-4,8,3)
 scene.add(mesh,light,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 camera.position.set(Math.sin(.6)*.613,.79,Math.cos(.6)*.613);camera.lookAt(0,0,0);camera.updateMatrixWorld()
 // 模型在镜头坐标里的范围：[最小, 最大]。同一个模型要画几种大小，只算一次。
 const spans=new WeakMap()
 function span(g){
  if(!spans.has(g)){
   const at=g.attributes.position,lo=new T.Vector3(1/0,1/0,1/0),hi=new T.Vector3(-1/0,-1/0,-1/0)
   for(let i=0;i<at.count;i++){v.fromBufferAttribute(at,i).applyQuaternion(mesh.quaternion).applyMatrix4(camera.matrixWorldInverse);lo.min(v);hi.max(v)}
   spans.set(g,[lo,hi])
  }
  return spans.get(g)
 }
 // 仍在原来的画布左下角画，保证色彩空间和按像素坐标抖动的玻璃不变。
 // 一批共用一个像素缓冲。每张只排入一次拷贝，栅栏通过以后才把整批取回。
 const batch=[]
 let buffer,sync,bytes,used=0,lost=false
 canvas.addEventListener('webglcontextlost',()=>lost=true)
 function paint(target,size,lens=camera){
  lens.updateProjectionMatrix()
  renderer.setViewport(0,0,size,size)
  renderer.render(scene,lens)
  if(!buffer){
   // 只有独立的物品对照表（scripts/items.js）同步取图。
   bytes??=new Uint8Array(most*most*4)
   gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,bytes)
   return outline(target,size,bytes)
  }
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer)
  gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,used)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null)
  batch.push([target,size,used])
  used+=size*size*4
 }
 function outline(target,size,raw){
  target.width=target.height=size
  const ctx=target.getContext('2d',{willReadFrequently:true}),out=ctx.createImageData(size,size),c=out.data
  // 读出来的像素自下而上。空像素挨着机身的涂黑。
  const pixels=new Uint32Array(raw.buffer,raw.byteOffset,size*size),dest=new Uint32Array(c.buffer)
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   const i=(size-1-y)*size+x,o=y*size+x,a=i*4+3
   if(raw[a])dest[o]=pixels[i]
   else if(x&&raw[a-4]||x+1<size&&raw[a+4]||y&&raw[a+size*4]||y+1<size&&raw[a-size*4])c[o*4+3]=255
  }
  ctx.putImageData(out,0,0)
 }
 // 采集画面统一以 (16,32) 为落点，按镜头坐标摆好再转回世界坐标。
 function frame(model,target,lens=camera,size=48){
  mesh.geometry=model.geometry
  mesh.position.applyQuaternion(camera.quaternion)
  mesh.quaternion.premultiply(camera.quaternion)
  paint(target,size,lens)
 }
 return {
  prepare(count){
   buffer=gl.createBuffer()
   if(!buffer)throw Error('图标像素缓冲不可用')
   gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer)
   bytes=new Uint8Array(most*most*4*count)
   gl.bufferData(gl.PIXEL_PACK_BUFFER,bytes.length,gl.STREAM_READ)
   gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null)
   renderer.compile(scene,camera)
  },
  lost:()=>lost||gl.isContextLost(),
  flush(){
   sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0)
   if(!sync)throw Error('图标读回失败')
   gl.flush()
  },
  poll(){
   if(!sync)return renderer.info.programs.every(p=>p.isReady())
   const result=gl.clientWaitSync(sync,0,0)
   if(result===gl.TIMEOUT_EXPIRED)return false
   if(result===gl.WAIT_FAILED)throw Error('图标读回失败')
   gl.deleteSync(sync);sync=null
   gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer)
   gl.getBufferSubData(gl.PIXEL_PACK_BUFFER,0,bytes,0,used)
   gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null)
   for(const [target,size,start] of batch)outline(target,size,bytes.subarray(start))
   batch.length=used=0
   return true
  },
  // model 不给时画 item 的模型；舱室没有机器定义，直接给模型。size 是边长，一个像素对一个界面像素，不超过 most；pad 是描边之外四周再空几个像素。
  draw(item,target,model,size,pad=0){
   mesh.geometry=(model??models.tile(item,{links:item.type==='pipe'?5:0})).geometry
   mesh.position.set(0,0,0);mesh.quaternion.identity()
   if(model?.pose)mesh.quaternion.copy(model.pose)
   // 取景框对准模型在镜头里的正中，高矮不同的机器在格子里才都居中。
   const [lo,hi]=span(mesh.geometry),x=(lo.x+hi.x)/2,y=(lo.y+hi.y)/2
   // 多格机器按占地缩小，整台放进同一格图标里；还装不下的再缩一点，四边留一个像素给描边。
   const r=Math.max(.78*Math.max(...item?.size??[1]),Math.max(hi.x-lo.x,hi.y-lo.y)/2*size/(size-2-2*pad))
   camera.left=x-r;camera.right=x+r;camera.bottom=y-r;camera.top=y+r;camera.near=-hi.z-1;camera.far=1-lo.z
   paint(target,size)
  },
  punch(model,target,i){
   // 出拳沿视线远离镜头。透视只用于拳头，袖口比指节更靠近镜头。
   const lens=new T.PerspectiveCamera(55,1,.1,10)
   lens.quaternion.copy(camera.quaternion)
   lens.setViewOffset(56,56,12,-4,56,56)
   const knuckle=new T.Vector3(-1.75,0,8).divideScalar(16)
   const t=[0,.12,.38,.75,1,.96,.62][i]
   mesh.quaternion.setFromEuler(new T.Euler(-2.42+.36*t,0,.38+.12*t,'ZXY'))
   mesh.rotateZ(-.25+.14*t)
   mesh.position.set(.21*t,-.04*t,-4.6+1.18*t).sub(v.copy(knuckle).applyQuaternion(mesh.quaternion))
   frame(model,target,lens,56)
  },
  // 握点在柄上 y=18 处，刃尖用建模坐标。固定比例和落点，不能逐帧按包围盒居中。
  swing(model,kind,target,i){
   const tip={pickaxe:[19,6,-.12],axe:[15.5,1,.08],shovel:[8,-6,.48]}[kind]
   if(!tip)return
   const unit=1/14
   camera.left=-16*unit;camera.right=32*unit;camera.bottom=-16*unit;camera.top=32*unit
   camera.near=-4;camera.far=4
   const [x,y,angle]=tip,grip=new T.Vector3(0,4,10).divideScalar(16)
   const edge=new T.Vector3(x-8,0,y-18).divideScalar(16)
   // 镜头坐标里，柄朝右、刃朝下；略侧过来露出厚度。
   const base=new T.Quaternion().setFromEuler(new T.Euler(-Math.PI/2,0,-Math.PI/2,'ZXY'))
   const pose=t=>mesh.quaternion.setFromEuler(new T.Euler(0,0,angle-t)).multiply(base)
    .multiply(new T.Quaternion().setFromEuler(new T.Euler(0,0,.56-.25*t)))
   pose(0)
   const pivot=edge.applyQuaternion(mesh.quaternion).negate()
   const t=[0,.18,.54,.97,1.25,1.32,.85][i]
   pose(kind==='shovel'?t*.76:t)
   mesh.position.copy(pivot).sub(v.copy(grip).applyQuaternion(mesh.quaternion))
   frame(model,target)
  },
  dispose(){
   if(!lost&&sync)gl.deleteSync(sync)
   if(!lost&&buffer)gl.deleteBuffer(buffer)
   material.dispose();renderer.dispose()
   if(!gl.isContextLost())renderer.forceContextLoss()
  },
 }
}
