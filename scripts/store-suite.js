// 存储后端的一致性测试：memory.js 和 idb.js 跑同一套，node 和浏览器都能用，所以不依赖 node:assert。
// 由 scripts/store.js 调用，接口约定见 src/runtime/store/backend.js。
const same=(got,want,what)=>{
 const s=v=>JSON.stringify(v,(k,v)=>v instanceof Uint8Array?{bytes:[...v]}:v===undefined?'undefined':v)
 if(s(got)!==s(want))throw Error(`${what}：得到 ${s(got)}，应为 ${s(want)}`)
}
const sleep=ms=>new Promise(go=>setTimeout(go,ms))
// 必须失败，返回 [reason, cause.name 或 message]。
const failure=async(p,what)=>{
 const e=await p.then(()=>{throw Error(what+'：应当失败却成功了')},e=>e)
 if(e.name!=='StoreError')throw e
 return [e.reason,e.cause&&(e.cause.name==='Error'?e.cause.message:e.cause.name)]
}
const tests={
 '各种值原样存取，存入后改动原件无影响':async({open})=>{
  const db=await open('t',['a','b'])
  const bytes=new Uint8Array([1,2,3]),object={n:1,list:['中文',null]}
  await db.tx(['a','b'],'readwrite',async t=>{
   t.put('a','bytes',bytes);t.put('a','object',object);t.put('b','text','')
   bytes[0]=9;object.n=2
  })
  const got=await db.tx(['a','b'],'readonly',t=>Promise.all([t.get('a','bytes'),t.get('a','object'),t.get('b','text'),t.get('b','none')]))
  same(got,[new Uint8Array([1,2,3]),{n:1,list:['中文',null]},'',undefined],'读回')
 },
 '回调抛错时跨仓库全部回滚':async({open})=>{
  const db=await open('t',['a','b'])
  await db.tx('a','readwrite',async t=>{await t.put('a','k',1)})
  same(await failure(db.tx(['a','b'],'readwrite',async t=>{
   await t.put('a','k',2);await t.put('b','k',2);await t.delete('a','k')
   throw Error('前序不符')
  }),'抛错'),['abort','前序不符'],'原因')
  same(await db.tx(['a','b'],'readonly',t=>Promise.all([t.scan('a',{}),t.scan('b',{})])),[[['k',1]],[]],'回滚后')
 },
 'add 撞键就回滚，接住错误也一样':async({open})=>{
  const db=await open('t',['a'])
  await db.tx('a','readwrite',t=>t.add('a','k',1))
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);await t.add('a','k',2)}),'撞键'),['abort','ConstraintError'],'原因')
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);await t.add('a','k',2).catch(()=>{})}),'接住'),['abort','ConstraintError'],'接住之后')
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);t.add('a','k',2)}),'没等'),['abort','ConstraintError'],'没等结果')
  same(await failure(db.tx('a','readwrite',async t=>{t.add('a','k',2);t.put('a','x',1);await t.get('a','x')}),'后面的请求'),['abort','ConstraintError'],'原因不被后面的 AbortError 盖掉')
  same(await failure(db.tx('a','readwrite',async t=>{await t.add('a','k',2).catch(()=>{});await t.put('a','x',1)}),'接住再写'),['abort','ConstraintError'],'原因不被后来的请求盖掉')
  same(await failure(db.tx('a','readwrite',async t=>{await t.add('a','k',2).catch(()=>{throw Error('序号已用')})}),'换错'),['abort','序号已用'],'回调换的错')
  same(await db.tx('a','readonly',t=>t.scan('a',{})),[['k',1]],'内容')
 },
 '没发出去的请求也让事务回滚':async({open})=>{
  const db=await open('t',['a','b'])
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);t.put('a','f',()=>{})}),'函数'),['abort','DataCloneError'],'不能克隆')
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);t.put('a',null,1)}),'坏键'),['abort','TypeError'],'键')
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);t.put('b','x',1)}),'范围外'),['abort','NotFoundError'],'仓库不在范围里')
  same(await failure(db.tx('a','readonly',async t=>{t.put('a','x',1)}),'只读'),['abort','ReadOnlyError'],'只读')
  same(await failure(db.tx('a','readwrite',async t=>{t.put('a','x',1);t.clear('a')}),'缺范围'),['abort','TypeError'],'clear 必须给范围')
  same(await failure(db.tx('none','readonly',async()=>{}),'没有的仓库'),['abort','NotFoundError'],'没有的仓库')
  same(await db.tx('a','readonly',t=>t.keys('a',{})),[],'内容')
 },
 '按前缀和范围列出，限量、倒序、删一段':async({open})=>{
  const db=await open('t',['a'])
  const keys=['a','a/','a/1','a/10','a/2','a0','b','中','𠮷','\uffff','\uffffx']
  await db.tx('a','readwrite',async t=>{for(const k of [...keys].reverse())t.put('a',k,k+'!')})
  const ask=(range,options)=>db.tx('a','readonly',async t=>{
   const k=await t.keys('a',range,options)
   same(await t.scan('a',range,options),k.map(k=>[k,k+'!']),'scan 与 keys 一致')
   return k
  })
  const order=[...keys].sort()
  same(await ask({}),order,'全部')
  same(await ask(''),order,'空前缀')
  same(await ask('a/'),['a/','a/1','a/10','a/2'],'前缀')
  same(await ask('\uffff'),['\uffff','\uffffx'],'最大的前缀')
  same(await ask({from:'a/1',to:'a/2'}),['a/1','a/10'],'范围不含末尾')
  same(await ask({from:'b',to:'b'}),[],'空范围')
  same(await ask({from:'c',to:'b'}),[],'反的范围')
  same(await ask({to:'a/1'}),['a','a/'],'只有上界')
  same(await ask('a/',{limit:2}),['a/','a/1'],'限量')
  same(await ask('a/',{limit:2,reverse:true}),['a/2','a/10'],'倒序限量')
  same(await ask({},{reverse:true}),[...order].reverse(),'倒序')
  same(await ask({},{limit:0}),[],'限量 0')
  same(await ask('没有',{reverse:true}),[],'倒序空')
  await db.tx('a','readwrite',async t=>{
   await t.clear('a','a/');await t.clear('a',{from:'x',to:'b'})
   t.put('a','a/3','new')
   same(await t.keys('a',{}),['a','a/3','a0',...order.slice(order.indexOf('b'))],'事务里看得到自己的改动')
   await t.delete('a','a0');await t.delete('a','没有')
   same(await t.get('a','a0'),undefined,'删掉的')
  })
  await db.tx('a','readwrite',t=>t.clear('a',{}))
  same(await ask({}),[],'清空')
 },
 '数字和数组键':async({open})=>{
  const db=await open('t',['a'])
  const keys=[2,10,'1','w',['v',1],['w'],['w',-1],['w',2],['w',10],['w','1',0],['w','1',3],['w','10',0],['w','2'],['w2',0]]
  await db.tx('a','readwrite',async t=>{
   for(const k of [...keys].reverse())t.put('a',k,k)
   same(await t.keys('a',{}),keys,'没提交时的先后')
  })
  const ask=(range,options)=>db.tx('a','readonly',t=>t.keys('a',range,options))
  same(await ask({}),keys,'先后')
  same(await ask(['w']),keys.slice(5,13),'数组前缀')
  same(await ask(['w','1']),[['w','1',0],['w','1',3]],'两项前缀')
  same(await ask(['w','1'],{limit:1,reverse:true}),[['w','1',3]],'最后一个')
  same(await ask(['x']),[],'没有的前缀')
  same(await ask('w'),['w'],'字符串前缀不含数组')
  same(await ask({from:['w','1',1],to:['w','2']}),[['w','1',3],['w','10',0]],'数组范围')
  await db.tx('a','readwrite',async t=>{
   t.put('a',['w',2],'new');t.delete('a',['w']);t.clear('a',['w','1'])
   const k=['w',2],got=t.get('a',k)
   k[1]=10
   same(await got,'new','请求发出后改动键无影响')
   same(await t.keys('a',['w']),[['w',-1],['w',2],['w',10],['w','10',0],['w','2']],'事务里看得到自己的改动')
  })
  same((await ask({})).length,keys.length-3,'提交后')
  for(const k of [[null],[['w']],NaN,undefined])same(await failure(db.tx('a','readonly',t=>t.get('a',k)),'坏键'),['abort','TypeError'],'坏键')
 },
 '两条连接交错自增，一次不丢':async({open})=>{
  const a=await open('t',['a']),b=await open('t',['a'])
  const bump=db=>db.tx('a','readwrite',async t=>{const n=await t.get('a','n')??0;await t.put('a','n',n+1);return n+1})
  const got=await Promise.all(Array.from({length:20},(_,i)=>bump(i%2?a:b)))
  same(got.sort((x,y)=>x-y),Array.from({length:20},(_,i)=>i+1),'返回值')
 },
 '回调里等外部异步就失败':async({open})=>{
  const db=await open('t',['a'])
  const message=()=>new Promise(go=>{const c=new MessageChannel();c.port1.onmessage=()=>{c.port1.close();go()};c.port2.postMessage(0)})
  const outside=async(fn,what)=>{
   const [reason,cause]=await failure(db.tx('a','readwrite',fn),what)
   same(cause,'TransactionInactiveError',what)
   if(!['abort','unknown'].includes(reason))throw Error(what+'：'+reason)
   return reason
  }
  await outside(async t=>{await t.get('a','k');await sleep(20);await t.put('a','after',1)},'等完再写')
  same(await outside(async t=>{await t.put('a','before',1);await sleep(20)},'写完再等'),'unknown','已经自己提交')
  await outside(async t=>{await t.get('a','k');await message();t.put('a','after',1)},'等一条消息')
  await outside(async t=>{await t.get('a','k');await db.tx('a','readonly',t=>t.get('a','k'));t.put('a','after',1)},'等另一个事务')
  // 前面的请求还没做完，事务还开着，等的东西就回来了。
  const busy=t=>{for(let i=0;i<500;i++)t.get('a','k')}
  await outside(async t=>{busy(t);await message()},'排着队时等一条消息')
  await outside(async t=>{busy(t);await message();await t.put('a','after',1)},'排着队时等完再写')
  same(await db.tx('a','readonly',t=>t.keys('a',{})),['before'],'等之后写的都没进去')
  // 微任务不算外部。
  await db.tx('a','readwrite',async t=>{for(let i=0;i<50;i++)await null;await t.get('a','k');for(let i=0;i<50;i++)await null;await t.put('a','micro',1)})
  same(await db.tx('a','readonly',t=>t.get('a','micro')),1,'隔着微任务')
 },
 '空回调、没等的写入和返回值':async({open})=>{
  const db=await open('t',['a'])
  same(await db.tx('a','readwrite',()=>7),7,'同步返回')
  same(await db.tx('a','readwrite',t=>{for(let i=0;i<50;i++)t.put('a','k'+i,i);return 'done'}),'done','没等写入')
  same((await db.tx('a','readonly',t=>t.keys('a','k'))).length,50,'都写进去了')
  same(await failure(db.tx('a','readwrite',t=>{t.put('a','x',1);throw Error('同步')}),'同步抛错'),['abort','同步'],'同步抛错')
 },
 '持久性提示传得到事务':async({open})=>{
  const db=await open('t',['a'])
  for(const durability of ['strict','relaxed'])same(await db.tx('a','readwrite',t=>{t.put('a','k',1);return t.durability},{durability}),durability,'生效的模式')
 },
 '关闭之后':async({open})=>{
  const db=await open('t',['a'])
  const last=db.tx('a','readwrite',async t=>{await t.get('a','k');await t.put('a','k',1)})
  db.close()
  await last
  same(await failure(db.tx('a','readonly',t=>t.get('a','k')),'关闭后'),['closed','InvalidStateError'],'原因')
  same(await (await open('t',['a'])).tx('a','readonly',t=>t.get('a','k')),1,'关闭前开始的事务')
 },
 '升级补建仓库，旧连接让路':async({open})=>{
  const old=await open('t',['a'])
  await old.tx('a','readwrite',t=>t.put('a','k',1))
  same(await failure(open('t',['a','b']),'没加版本号'),['abort','缺仓库 b'],'缺仓库')
  // 没有处理函数的旧连接自动关闭。
  const db=await open('t',['a','b'],{version:2})
  same(await failure(old.tx('a','readonly',t=>t.get('a','k')),'旧连接'),['closed','InvalidStateError'],'旧连接')
  same(await db.tx(['a','b'],'readonly',t=>Promise.all([t.get('a','k'),t.keys('b',{})])),[1,[]],'内容还在')
  same(await failure(open('t',['a']),'旧代码'),['abort','VersionError'],'版本太低')
 },
 '旧连接不肯关时升级和删库被阻塞':async({open,drop})=>{
  let asked=0
  const old=await open('t',['a'],{onversionchange:()=>asked++})
  const e=await open('t',['a','b'],{version:2}).then(()=>{throw Error('应当被阻塞')},e=>e)
  same([e.reason,asked],['blocked',1],'阻塞')
  await old.tx('a','readwrite',t=>t.put('a','k',1))
  old.close()
  await e.free
  const db=await open('t',['a','b'],{version:2,onversionchange:()=>asked++})
  same(await db.tx('a','readonly',t=>t.get('a','k')),1,'等到之后')
  const d=await drop('t').then(()=>{throw Error('应当被阻塞')},e=>e)
  same([d.reason,asked],['blocked',2],'删库阻塞')
  db.close()
  await d.free
  same(await (await open('t',['a'])).tx('a','readonly',t=>t.keys('a',{})),[],'删完是新库')
 }
}
// open 和 drop 来自后端。每条测试用自己的库名，开始前和结束后都删掉。返回通过的条数，失败的抛出。
export async function suite({open,drop},prefix){
 let n=0
 for(const [title,test] of Object.entries(tests)){
  const name=prefix+'-'+n,links=[]
  await drop(name)
  try{
   await test({
    open:async(_,...a)=>{const db=await open(name,...a);links.push(db);return db},
    drop:()=>drop(name)
   })
  }catch(e){throw Error(title+'：'+e.message,{cause:e})}
  for(const l of links)l.close()
  await drop(name)
  n++
 }
 return n
}
