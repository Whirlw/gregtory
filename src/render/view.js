import * as T from 'three'
import {Chunks,pitch} from './chunks.js'
import {texel} from '../pixel.js'

export function createView(canvas,size,registry,art,models,stats){
 const [w,h,n]=size,scene=new T.Scene(),camera=new T.OrthographicCamera()
 const renderer=new T.WebGLRenderer({canvas,antialias:false})
 renderer.setClearColor(0x0b0e17)
 const light=new T.DirectionalLight(0xfff4e0,2.3)
 light.position.set(-4,8,3)
 scene.add(light,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 const chunks=new Chunks(scene,size,registry,models)
 const pixels=(source,repeat)=>{
  const t=new T.CanvasTexture(source)
  t.colorSpace=T.SRGBColorSpace;t.magFilter=T.NearestFilter
  t.wrapS=t.wrapT=T.RepeatWrapping;t.repeat.set(...repeat)
  t.anisotropy=renderer.capabilities.getMaxAnisotropy()
  return t
 }
 const flat=(material,y)=>{
  const mesh=new T.Mesh(new T.PlaneGeometry(w,h),material)
  mesh.rotation.x=-Math.PI/2
  mesh.position.set((w-1)/2,y,(h-1)/2)
  return mesh
 }
 // 地面：压暗的混凝土地砖，每格一张贴图。
 const floor=flat(new T.MeshBasicMaterial({map:pixels(art.canvas('floor'),[w,h]),color:0x56616d}),-.02)
 // 当前层的半透明网格板：下层透过它压暗可见。每格 32 像素、线宽 1 像素，每 4 格一条亮线。
 const grid=document.createElement('canvas')
 grid.width=grid.height=128
 const ctx=grid.getContext('2d')
 ctx.fillStyle='#0f6a94';ctx.globalAlpha=.36;ctx.fillRect(0,0,128,128)
 const line=(color,alpha,step)=>{
  ctx.fillStyle=color;ctx.globalAlpha=alpha
  for(let i=0;i<128;i+=step)for(const r of [[i,0,1,128],[0,i,128,1]]){ctx.clearRect(...r);ctx.fillRect(...r)}
 }
 line('#3fd0f5',.42,32);line('#8cecff',.85,128)
 const sheet=flat(new T.MeshBasicMaterial({map:pixels(grid,[w/4,h/4]),transparent:true,depthWrite:false}),0)
 sheet.renderOrder=1
 const cursor=new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1,1,1)),new T.LineBasicMaterial({color:0xffc055,depthTest:false,transparent:true}))
 cursor.renderOrder=3
 scene.add(floor,sheet,cursor)
 // 建造预览：半透明的模型本体，冲突格另加红框。
 const ghosts=new T.Group()
 scene.add(ghosts)
 const ghost=tint=>new T.MeshBasicMaterial({map:art.texture,vertexColors:true,alphaTest:.5,transparent:true,opacity:.62,color:tint,depthWrite:false})
 const good=ghost(0x9dffd9),bad=ghost(0xff7a66)
 const outline=new T.EdgesGeometry(new T.BoxGeometry(.96,.5,.96))
 const frame=new T.LineBasicMaterial({color:0xff5a3c,depthTest:false,transparent:true})
 // cells: [格, 冲突, 机器定义, 管道的连接状态]。
 function preview(cells){
  ghosts.clear()
  for(const [i,conflict,item,links] of cells){
   const [x,y,z]=chunks.point(i)
   const add=mesh=>{mesh.renderOrder=2;mesh.position.set(x,z*pitch,y);ghosts.add(mesh)}
   if(item)add(new T.Mesh(models.tile(item,{links}).geometry,conflict?bad:good))
   if(conflict){
    const wire=new T.LineSegments(outline,frame)
    add(wire);wire.position.y+=.27;wire.renderOrder=4
   }
  }
  draw()
 }
 const ray=new T.Raycaster(),plane=new T.Plane(new T.Vector3(0,1,0))
 const state={layer:n-1,selected:-1}
 let width,height,angle,zoom,cx,cy,queued=false
 function draw(){
  if(queued)return
  queued=true
  requestAnimationFrame(()=>{
   queued=false
   const {layer,selected}=state
   chunks.layers.forEach((g,i)=>g.visible=i<=layer)
   sheet.position.y=layer*pitch-.006
   const [x,y,z]=chunks.point(selected)
   cursor.visible=selected>=0&&z===layer
   cursor.position.set(x,z*pitch+.51,y)
   renderer.render(scene,camera)
   stats(renderer.info.render.calls)
  })
 }
 function update(){
  const scale=Math.min(width/16,height/11)*zoom
  camera.right=width/(2*scale);camera.left=-camera.right
  camera.top=height/(2*scale);camera.bottom=-camera.top
  const target=new T.Vector3(cx,(n-1)*pitch/2,cy)
  const dist=Math.max(w,h,n*pitch)*3
  camera.far=dist*2
  camera.position.set(Math.sin(angle)*.613,.79,Math.cos(angle)*.613).multiplyScalar(dist).add(target)
  camera.lookAt(target);camera.updateProjectionMatrix();camera.updateMatrixWorld()
  state.moved?.()
  draw()
 }
 // 低分辨率渲染后按整数倍放大：每个画布像素对齐界面的像素网格。
 function resize(){
  const px=texel(),rect=canvas.parentElement.getBoundingClientRect()
  const rw=Math.max(1,Math.ceil(rect.width/px-.01)),rh=Math.max(1,Math.ceil(rect.height/px-.01))
  width=rw*px;height=rh*px
  canvas.style.width=width+'px';canvas.style.height=height+'px'
  renderer.setSize(rw,rh,false)
  update()
 }
 function home(){angle=.32;zoom=1;cx=Math.floor(w/2);cy=Math.floor(h/2);resize()}
 home()
 new ResizeObserver(resize).observe(canvas.parentElement)
 function project(x,y){
  const rect=canvas.getBoundingClientRect()
  ray.setFromCamera({x:(x-rect.left)*2/width-1,y:1-(y-rect.top)*2/height},camera)
  plane.constant=-state.layer*pitch
  return ray.ray.intersectPlane(plane,new T.Vector3())
 }
 function pick(x,y,inspect){
  const at=project(x,y)
  if(inspect){
   const hit=ray.intersectObject(chunks.layers[state.layer]).find(h=>h.point.y>=state.layer*pitch-.01)
   if(hit)return hit.object.userData.indices[hit.instanceId]
  }
  return chunks.index(Math.round(at.x),Math.round(at.z),state.layer)
 }
 function move(x,y,dx=0,dy=0,factor=1){
  const a=project(x-dx,y-dy)
  zoom=T.MathUtils.clamp(zoom*factor,.2,6)
  update()
  const b=project(x,y)
  cx=T.MathUtils.clamp(cx+a.x-b.x,0,w-1);cy=T.MathUtils.clamp(cy+a.z-b.z,0,h-1)
  update()
 }
 // 格子中心在页面上的坐标，给贴着设备弹出的界面定位。
 function screen(i){
  const [x,y,z]=chunks.point(i),v=new T.Vector3(x,z*pitch+.5,y).project(camera),rect=canvas.getBoundingClientRect()
  return [rect.left+(v.x+1)*width/2,rect.top+(1-v.y)*height/2]
 }
 // 水平方向 d（东、南、西、北）在屏幕上的朝向，y 向下为正。
 function heading(d){
  const c=Math.cos(angle+1e-6),s=Math.sin(angle+1e-6)
  return [[c,s],[-s,c],[-c,-s],[s,-c]][d]
 }
 // 键盘平移：按屏幕方向移动若干格。
 function pan(dx,dy){
  const c=Math.cos(angle),s=Math.sin(angle)
  cx=T.MathUtils.clamp(cx+dx*c+dy*s,0,w-1);cy=T.MathUtils.clamp(cy-dx*s+dy*c,0,h-1)
  update()
 }
 return {state,chunks,preview,draw,pick,home,move,pan,screen,heading,rotate(delta){angle+=delta;update()}}
}
