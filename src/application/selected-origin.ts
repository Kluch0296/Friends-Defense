import {safeReplyText} from './safe-reply-text.js';
// Private feasibility rule; selection authority remains runtime-config's XOR.
export function selectedOrigin(origin:string):boolean {
 try{const url=new URL(origin);return ['http:','https:'].includes(url.protocol)&&url.origin===origin&&!url.username&&!url.password&&Buffer.byteLength(origin,'utf8')<=512&&safeReplyText(origin)===origin&&!/[<>`@]/u.test(origin);}catch{return false;}
}
