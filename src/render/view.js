import * as T from 'three'
import {Chunks,pitch} from './chunks.js'

export function createView(canvas,size,registry,stats){
 const [w,h,n]=size,scene=new T.Scene(),camera=new T.OrthographicCamera()
 const renderer=new T.WebGLRenderer({canvas,antialias:false})
 renderer.setClearColor(0x101923)
 const light=new T.DirectionalLight(0xfff5df,2.35)
 light.position.set(-4,8,3)
 scene.add(light,new T.HemisphereLight(0xe9f6ff,0x809ab7,1.85))
 const chunks=new Chunks(scene,size,registry)
 const grid=document.createElement('canvas')
 grid.width=grid.height=64
 const ctx=grid.getContext('2d')
 ctx.fillStyle='#253441';ctx.fillRect(0,0,64,64)
 ctx.fillStyle='#192632';ctx.fillRect(0,0,64,2);ctx.fillRect(0,0,2,64)
 ctx.fillStyle='#455766';ctx.fillRect(5,5,3,3)
 const texture=new T.CanvasTexture(grid)
 texture.colorSpace=T.SRGBColorSpace
 texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.repeat.set(w,h)
 const floor=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map:texture}))
 floor.rotation.x=-Math.PI/2
 floor.position.set((w-1)/2,0,(h-1)/2)
 const cursor=new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1,1,1)),new T.LineBasicMaterial({color:0xffc055,depthTest:false,transparent:true}))
 cursor.renderOrder=2
 scene.add(floor,cursor)
 const ghosts=new T.Group()
 scene.add(ghosts)
 const outline=new T.EdgesGeometry(new T.BoxGeometry(.92,.42,.92))
 const good=new T.LineBasicMaterial({color:0x5effc5,depthTest:false,transparent:true})
 const bad=new T.LineBasicMaterial({color:0xff6544,depthTest:false,transparent:true})
 function preview(cells){
  ghosts.clear()
  for(const [i,conflict] of cells){
   const [x,y,z]=chunks.point(i)
   const wire=new T.LineSegments(outline,conflict?bad:good)
   wire.renderOrder=3;wire.position.set(x,z*pitch+.25,y);wire.userData.z=z;ghosts.add(wire)
  }
  draw()
 }
 const ray=new T.Raycaster(),plane=new T.Plane(new T.Vector3(0,1,0))
 const state={layer:n-1,screen:false,selected:-1}
 let width,height,angle,zoom,cx,cy,queued=false
 function draw(){
  if(queued)return
  queued=true
  requestAnimationFrame(()=>{
   queued=false
   const {layer,screen,selected}=state
   chunks.layers.forEach((g,i)=>g.visible=i<=layer&&(!screen||i===layer))
   for(const wire of ghosts.children)wire.visible=chunks.layers[wire.userData.z].visible
   floor.position.y=(screen?layer*pitch:0)-.01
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
  draw()
 }
 function resize(){
  width=canvas.clientWidth;height=canvas.clientHeight
  renderer.setSize(Math.ceil(width/2),Math.ceil(height/2),false)
  update()
 }
 function home(){angle=.32;zoom=1;cx=Math.floor(w/2);cy=Math.floor(h/2);resize()}
 home()
 new ResizeObserver(resize).observe(canvas)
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
 return {state,chunks,preview,draw,pick,home,move,rotate(delta){angle+=delta;update()}}
}
