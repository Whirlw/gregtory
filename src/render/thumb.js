import * as T from 'three'
import {deep} from './ink.js'
// 物品栏图标：用同一套模型和材质，在离屏画布上按游戏视角各渲染一张。
// 按界面像素的分辨率渲染，不做抗锯齿，再描一圈自身颜色的深色，与场景里的描边一致。
export function thumbnails(models){
 const canvas=document.createElement('canvas')
 const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:false})
 const scene=new T.Scene(),camera=new T.OrthographicCamera(-.78,.78,.78,-.78,.1,20),mesh=new T.Mesh(undefined,models.material)
 const light=new T.DirectionalLight(0xfff4e0,2.3),center=new T.Vector3(0,.46,0)
 light.position.set(-4,8,3)
 scene.add(mesh,light,new T.HemisphereLight(0xdfeaf5,0x59616b,1.5))
 camera.position.set(Math.sin(.6)*.613,.79,Math.cos(.6)*.613).multiplyScalar(6).add(center)
 camera.lookAt(center)
 return {
  // model 不给时画 item 的模型；舱室没有机器定义，直接给模型。size 是边长，一个像素对一个界面像素。
  draw(item,target,model,size){
   if(canvas.width!==size)renderer.setSize(size,size,false)
   mesh.geometry=(model??models.tile(item,{links:item.type==='pipe'?5:0})).geometry
   // 多格机器按占地缩小，整台放进同一格图标里。
   const [w,d,h]=item?.size??[1,1,1],s=Math.max(w,d,h)
   center.set((w-1)/2,.46*(1+(h-1)*1.16),(d-1)/2)
   camera.left=camera.bottom=-.78*s;camera.right=camera.top=.78*s;camera.far=20*s
   camera.position.set(Math.sin(.6)*.613,.79,Math.cos(.6)*.613).multiplyScalar(6*s).add(center)
   camera.lookAt(center);camera.updateProjectionMatrix()
   renderer.render(scene,camera)
   target.width=target.height=size
   const ctx=target.getContext('2d')
   for(const [x,y] of [[1,0],[-1,0],[0,1],[0,-1]])ctx.drawImage(canvas,x,y)
   const ring=ctx.getImageData(0,0,size,size),c=ring.data
   for(let i=0;i<c.length;i+=4)if(c[i+3])c.set([...deep(c[i],c[i+1],c[i+2]),255],i)
   ctx.putImageData(ring,0,0);ctx.drawImage(canvas,0,0)
  },
  dispose(){renderer.dispose();renderer.forceContextLoss()},
 }
}
