import * as T from 'three'
import {deep} from './ink.js'
// 物品栏图标：用同一套模型和材质，在离屏画布上按游戏视角各渲染一张。
// 按界面像素的分辨率渲染，不做抗锯齿，再描一圈自身颜色的深色，与场景里的描边一致。
// 画布大小固定，每张只画左下角那一块、只从显卡读一次像素，描边在内存里算：开局要连着画几百张，改画布大小和来回拷贝都很慢。
export function thumbnails(models,most=64){
 const canvas=document.createElement('canvas')
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:false}),gl=renderer.getContext()
 const scene=new T.Scene(),camera=new T.OrthographicCamera(),mesh=new T.Mesh(undefined,models.material)
 const light=new T.DirectionalLight(0xfff4e0,2.3),v=new T.Vector3(),raw=new Uint8Array(most*most*4)
 renderer.setSize(most,most,false)
 light.position.set(-4,8,3)
 scene.add(mesh,light,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 camera.position.set(Math.sin(.6)*.613,.79,Math.cos(.6)*.613);camera.lookAt(0,0,0);camera.updateMatrixWorld()
 // 模型在镜头坐标里的范围：[最小, 最大]。同一个模型要画几种大小，只算一次。
 const spans=new WeakMap()
 function span(g){
  if(!spans.has(g)){
   const at=g.attributes.position,lo=new T.Vector3(1/0,1/0,1/0),hi=new T.Vector3(-1/0,-1/0,-1/0)
   for(let i=0;i<at.count;i++){v.fromBufferAttribute(at,i).applyMatrix4(camera.matrixWorldInverse);lo.min(v);hi.max(v)}
   spans.set(g,[lo,hi])
  }
  return spans.get(g)
 }
 return {
  // model 不给时画 item 的模型；舱室没有机器定义，直接给模型。size 是边长，一个像素对一个界面像素，不超过 most；pad 是描边之外四周再空几个像素。
  draw(item,target,model,size,pad=0){
   mesh.geometry=(model??models.tile(item,{links:item.type==='pipe'?5:0})).geometry
   // 取景框对准模型在镜头里的正中，高矮不同的机器在格子里才都居中。
   const [lo,hi]=span(mesh.geometry),x=(lo.x+hi.x)/2,y=(lo.y+hi.y)/2
   // 多格机器按占地缩小，整台放进同一格图标里；还装不下的再缩一点，四边留一个像素给描边。
   const r=Math.max(.78*Math.max(...item?.size??[1]),Math.max(hi.x-lo.x,hi.y-lo.y)/2*size/(size-2-2*pad))
   camera.left=x-r;camera.right=x+r;camera.bottom=y-r;camera.top=y+r;camera.near=-hi.z-1;camera.far=1-lo.z
   camera.updateProjectionMatrix()
   renderer.setViewport(0,0,size,size)
   renderer.render(scene,camera)
   gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,raw)
   target.width=target.height=size
   const ctx=target.getContext('2d',{willReadFrequently:true}),out=ctx.createImageData(size,size),c=out.data
   // 读出来的像素自下而上。空像素挨着机身的（先看下、上，再看右、左）描一圈那个邻居的深色。
   const at=(x,y)=>x<0||y<0||x>=size||y>=size?-1:((size-1-y)*size+x)*4,solid=i=>i>=0&&raw[i+3]>0
   for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=at(x,y),o=(y*size+x)*4
    if(solid(i)){c.set(raw.subarray(i,i+4),o);continue}
    const n=[at(x,y+1),at(x,y-1),at(x+1,y),at(x-1,y)].find(solid)
    if(n!=null)c.set([...deep(raw[n],raw[n+1],raw[n+2]),255],o)
   }
   ctx.putImageData(out,0,0)
  },
  dispose(){renderer.dispose();renderer.forceContextLoss()},
 }
}
