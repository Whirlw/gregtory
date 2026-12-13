import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {pathToFileURL} from 'node:url'
const b=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']})
try{
const p=await b.newPage({viewport:{width:1200,height:800},hasTouch:true})
const errors=[];p.on('pageerror',e=>errors.push(e.message))
p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))})
await p.goto(pathToFileURL(process.cwd()+'/M-1.html').href)
async function snap(n){await p.waitForTimeout(550);await p.screenshot({path:'previews/'+n+'.jpg',quality:85})}
for(const key of ['a','b','c']){
 await p.keyboard.press(key)
 await snap(key+'-stack')
 await p.keyboard.press('2')
 await snap(key+'-cut')
 await p.locator('#screenOn').click()
 await snap(key+'-screen')
 assert.equal(await p.locator('#name').textContent(),'储能站')
 await p.locator('#screenOn').click()
 await p.keyboard.press('3')
}
await p.keyboard.press('a');await p.keyboard.press('1')
await snap('a')
await p.mouse.click(420,405)
assert.equal(await p.locator('#name').textContent(),'粉碎机')
await p.mouse.wheel(0,-200);await p.waitForTimeout(300)
assert.notEqual(await p.locator('#percent').textContent(),'100%')
await p.locator('#home').click()
await p.mouse.click(600,410)
assert.equal(await p.locator('#name').textContent(),'洗矿机')
for(let key of ['b','c']){await p.keyboard.press(key);await snap(key)}
await p.keyboard.press('b')
await p.mouse.move(500,400);await p.mouse.down({button:'right'});await p.mouse.move(710,400,{steps:5});await p.mouse.up({button:'right'})
await p.keyboard.press('3');await p.locator('#screenOn').click()
assert.match(await p.locator('#floor').textContent(),/L3/)
await p.locator('#screenOn').click();await p.keyboard.press('1');await p.keyboard.press('c')
await p.setViewportSize({width:390,height:844})
await snap('phone')
await p.locator('#trace').tap({timeout:2000});await p.locator('#jump').tap();await snap('water')
assert.match(await p.locator('#floor').textContent(),/L2/)
assert.equal(await p.locator('#name').textContent(),'回水立管')
assert.deepEqual(errors,[])
console.log('PASS')
}finally{await b.close()}

