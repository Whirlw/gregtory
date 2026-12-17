// 存储 Worker 的外壳。第一条消息带来一个端口，另一头在模拟 Worker（或主线程）手里，之后都走端口。
import {open} from './idb.js'
import {Service} from './service.js'
let service
self.onmessage=({data:{port,name}})=>{service??=new Service({open,name},port)}
