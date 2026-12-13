import {build} from 'esbuild'
import fs from 'node:fs'
for(const test of [false,true]){
 const contents=fs.readFileSync('main.js','utf8')+(test?'\n'+fs.readFileSync('stress.js','utf8'):'')
 const out=await build({stdin:{contents,resolveDir:process.cwd()},define:test?{BENCHMARK:'true'}:{},bundle:true,write:false,minify:true,format:'esm',target:'es2022'})
 const html=fs.readFileSync('prototype.html','utf8').replace('src="./main.js">',()=> '>'+out.outputFiles[0].text.replaceAll('</script','<\\/script'))
 fs.writeFileSync(test?'M-1-benchmark.html':'M-1.html',html)
}
