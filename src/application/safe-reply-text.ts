// Preserve printable identifiers in retained and replayed Discord results.
// Only unsupported controls and unpaired UTF-16 surrogates are made safe.
export function safeReplyText(value:string):string {
 const scalar=Array.from(value,point=>point.length===1&&point.charCodeAt(0)>=0xd800&&point.charCodeAt(0)<=0xdfff?'�':point).join('');
 return scalar.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu,' ');
}
