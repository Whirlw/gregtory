import {defineConfig} from 'vite'
import adb from './scripts/adb.js'
import sounds from './scripts/sounds.js'
// 开发服务只听 IPv4 回环：adb 反向转发连的是 127.0.0.1，Windows 上默认的 localhost 会只听 ::1。
// 插件给连上的安卓设备自动做 adb reverse，手机上也用 http://localhost:5180/ 访问。
// 依赖预构建只从 index.html 找入口，不去扫根目录遗留的 M-1 原型页面。
export default defineConfig({server:{host:'127.0.0.1'},optimizeDeps:{entries:['index.html']},plugins:[adb(),sounds()]})
