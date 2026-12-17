// 到数据库的连接。断开后下一次事务自动重连，每个写事务都要求严格持久。
import {CommitError,STORES} from './codec.js'
export class Link{
 #open
 #db=null
 // 浏览器实际给的持久性模式，第一次写过才知道。
 durability=null
 // now() 是 1970 年以来的毫秒，只写进头里给人看，不参与任何判断。
 constructor(open,name,now=Date.now){this.#open=open;this.name=name;this.now=now}
 #connect(){
  // 别的窗口要升级或删库时立刻让路。
  const drop=()=>{if(this.#db===ready)this.#db=null}
  const ready=this.#open(this.name,STORES,{onversionchange:()=>{drop();ready.then(db=>db.close())},onclose:drop})
  ready.catch(drop)
  return this.#db=ready
 }
 async #tx(stores,mode,fn,options){
  for(let again=true;;again=false){
   const ready=this.#db??this.#connect()
   try{return await (await ready).tx(stores,mode,fn,options)}
   catch(e){
    // 回调自己判断不该写，事务已经回滚。
    if(e.cause instanceof CommitError)throw e.cause
    if(e.reason==='closed'&&this.#db===ready)this.#db=null
    // closed 说明什么都没写，换一条连接重来一次。
    if(e.reason!=='closed'||!again)throw e
   }
  }
 }
 read(stores,fn){return this.#tx(stores,'readonly',fn)}
 write(stores,fn){return this.#tx(stores,'readwrite',t=>{this.durability=t.durability??'不报告';return fn(t)},{durability:'strict'})}
 async close(){
  const db=this.#db
  this.#db=null
  ;(await db?.catch(()=>{}))?.close()
 }
}
