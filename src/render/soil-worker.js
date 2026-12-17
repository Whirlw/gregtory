import {bake,floorAt} from './soil.js'
import {BLOCK} from './grid.js'
// 算一块地面的贴图，一块要几十毫秒，放在主线程会卡。第一条消息是地板的种类，其后是 {key,token,floor,x,y}。
let kinds
self.onmessage=({data})=>{
 if(!kinds){kinds=data;return}
 const {key,token,floor,x,y}=data,baked=bake(kinds,floorAt(floor),x,y,BLOCK,BLOCK)
 self.postMessage({key,token,baked},[baked.data.buffer])
}
