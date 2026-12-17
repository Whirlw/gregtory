// 事务型键值后端的公共约定。idb.js（浏览器）和 memory.js（node 测试）实现同一套接口，跑同一套一致性测试 scripts/store-suite.js。
//
// open(name,stores,{version=1,onversionchange,onclose}) → Promise<db>
//  库不存在或版本变高时补建缺的仓库。onversionchange：别的连接要升级或删库，收到后应尽快 db.close()；不传就自动关。
//  onclose：连接被浏览器强行断开（清除网站数据、存储进程崩溃），之后的操作都以 closed 失败。
//  有旧连接不肯关时以 blocked 失败。请求仍排着队，e.free 在旧连接关掉、升级做完后兑现，等它再重新 open。
// drop(name) → Promise，删库，阻塞规则与 open 相同。
// db.tx(stores,'readonly'|'readwrite',async t=>{…},{durability}) → Promise<回调的返回值>
//  事务 complete 才兑现。回调抛错就整个回滚。durability 是 'strict' 或 'relaxed'，t.durability 是实际生效的模式。
//  任何一次写入失败（包括 add 撞键）都让整个事务回滚，不能在回调里接住再继续。
//  没有未完成的请求时事务会自己提交，所以回调里只能等 t 的方法，不能等计时器、网络、WASM、哈希或另一个事务。
//  等了就以 cause 为 TransactionInactiveError 的错误失败：还没提交的回滚（abort），已经自己提交掉的报 unknown。
// db.close()，已开始的事务仍会做完。
//
// t.get(store,key) → 值或 undefined　　t.put(store,key,value)　　t.add(store,key,value)　　t.delete(store,key)
// t.clear(store,range)　删一段，range 必填，删全部传 {}
// t.scan(store,range,{limit,reverse}) → [[键,值]…]　　t.keys(store,range,{limit,reverse}) → [键…]
//  键是字符串、数字或它们的数组。数字排在字符串前，字符串按 UTF-16 码元，数组最后、逐项比较。
//  range 是前缀或 {from,to}（含 from 不含 to，都可省略）：字符串取以它开头的字符串键，数组取以这几项开头的数组键。
//  值按结构化克隆存取。

// reason 说明库里现在是什么样：
//  abort   没有写进去。cause 是回调抛的错或数据库的错
//  quota   空间不足，没有写进去
//  closed  连接已关，没有写进去
//  blocked 升级或删库被其他连接挡着
//  unknown 不知道写进去没有，要重新读库才能判断
export class StoreError extends Error{
 constructor(reason,cause){
  super(cause?.message?reason+': '+cause.message:reason,{cause})
  this.name='StoreError'
  this.reason=reason
 }
}
export const inactive=()=>new DOMException('等了事务以外的异步操作','TransactionInactiveError')
// 回滚的原因。failed 是第一个失败的请求，cause 是回调抛出的错。一个请求失败后，别的请求报 AbortError、
// 再发的请求报 TransactionInactiveError，它们从回调里抛出来时都不是原因。
export const blame=(failed,cause)=>cause&&cause.name!=='AbortError'&&cause.name!=='TransactionInactiveError'?cause:failed??cause
// 统一成 [from,to)，null 表示不限。
export function bounds(range){
 if(typeof range==='string'){
  // 末尾能加一的码元加一，后面的丢掉，就是大于所有带这个前缀的字符串的最小值。
  const end=range.replace(/\uffff+$/,'')
  return [range,end?end.slice(0,-1)+String.fromCharCode(end.charCodeAt(end.length-1)+1):null]
 }
 // 数组排在数字和字符串之后，末项是数组的键大于所有以这几项开头的键。
 if(Array.isArray(range))return [checkKey(range),[...range,[]]]
 if(!range||typeof range!=='object')throw new TypeError('range')
 return [range.from,range.to].map(k=>k===undefined?null:checkKey(k))
}
const simple=k=>typeof k==='string'||Number.isFinite(k)
export function checkKey(key){
 if(!(Array.isArray(key)?key.every(simple):simple(key)))throw new TypeError('键只能是字符串、数字或它们的数组')
 return key
}
const rank=k=>Array.isArray(k)?2:typeof k==='string'?1:0
// 键的先后，与 IndexedDB 相同。
export function compare(a,b){
 if(rank(a)!==rank(b))return rank(a)-rank(b)
 if(!Array.isArray(a))return a<b?-1:a>b?1:0
 for(let i=0;i<a.length&&i<b.length;i++){const c=compare(a[i],b[i]);if(c)return c}
 return a.length-b.length
}
