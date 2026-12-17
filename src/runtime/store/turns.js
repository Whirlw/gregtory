// 同一个名字的事按发出的先后一件一件做，前一件有了结果才轮到下一件。重试不能算新的一件：早发的重试排到后面去，
// 就会盖掉中间已经确认的。
export class Turns{
 #last=new Map()
 run(name,fn){
  const go=(this.#last.get(name)??Promise.resolve()).then(fn),end=go.then(()=>{},()=>{}).then(()=>{if(this.#last.get(name)===end)this.#last.delete(name)})
  this.#last.set(name,end)
  return go
 }
}
