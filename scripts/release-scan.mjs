// Secret and private-host scanner for tracked repository files and release bundles.
// Findings carry only rule, relative path and line number; matched text is never returned or printed.
import {spawnSync} from 'node:child_process';
import {readFileSync,readdirSync} from 'node:fs';
import {isIPv6} from 'node:net';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TOKEN=/[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/;
const PRIVATE_KEY=/-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const ENV_SECRET_LINE=/^(DISCORD_TOKEN|ADMIN_TOKEN)=\S/;
const DEV_PATH=/[A-Za-z]:\\{1,2}Users\\{1,2}|\/home\/[a-z_][a-z0-9_-]*\//;
const QUAD=/(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d)/g;
const URL_HOST=/(?:https?|wss?):\/\/([^\s/?#"'`<>)\\;,]*)/gi;
const LOCK_RESOLVED=/"resolved"\s*:\s*"([^"]*)"/;
const LOCK_REGISTRY_HOST='registry.npmjs.org';
const AUDIO_CREDIT_PATHS=new Set(['public/sounds/credits.txt','dist/public/sounds/credits.txt']);
const AUDIO_CREDIT_HOST=/^(?:freesound|creativecommons)\.org$/;
const FONT_LICENSE_PATHS=new Set(['public/fonts/OFL-Alegreya.txt','public/fonts/OFL-Golos-Text.txt','dist/public/fonts/OFL-Alegreya.txt','dist/public/fonts/OFL-Golos-Text.txt']);
const FONT_LICENSE_HOST=/^(?:scripts\.sil\.org|github\.com)$/;
const ALLOWED_HOSTS=new Set(['localhost','127.0.0.1','::1','0.0.0.0','discord.com','discordapp.com','cdn.discordapp.com','gateway.discord.gg','nodejs.org','www.w3.org']);
const ALLOWED_DOMAINS=['example.com','example.org','example.net'];
const STRICT_PREFIXES=['src/','web/','public/','config/','scripts/','deploy/','docs/ops/','tools/'];
const STRICT_FILES=new Set(['README.md','package.json']);
const IPV6_CANDIDATE=/(?<![0-9A-Za-z_.])([0-9A-Fa-f:.]{2,45})(?:%[0-9A-Za-z._-]+)?(?![0-9A-Za-z_])/g;
const TLDS='com|net|org|io|ru|su|dev|app|pro|link|name|info|me|xyz|online|site|tech|cloud|host|club|top|biz|cc|co|tv|us|uk|de|eu|local|lan|internal|home|corp|localdomain';
const BARE_HOST=new RegExp('(?<![A-Za-z0-9_.\\/-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:'+TLDS+'))(?![A-Za-z0-9_-])','gi');
const WHOLE_LINE_EXT=new Set(['.md','.txt','.conf','.example','.service','.timer','.nft','.yml','.yaml','.toml','.sh','.json','.jsonl']);
const CODE_EXT=new Set(['.ts','.mjs','.js','.cjs','.html','.css']);
const STRING_LITERAL=/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const BARE_HOST_SUFFIXES=['.localhost','.test','.invalid','.example'];

const quads=line=>[...line.matchAll(QUAD)].map(m=>[m[1],m[2],m[3],m[4]].map(Number)).filter(q=>q.every(o=>o<=255));
const isPrivate=([a,b,c])=>a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===169&&b===254);
const isAllowedPublic=([a,b,c,d])=>(a===127&&b===0&&c===0&&d===1)||(a===0&&b===0&&c===0&&d===0)||(a===192&&b===0&&c===2)||(a===198&&b===51&&c===100)||(a===203&&b===0&&c===113);
// A host cut at a template or placeholder character keeps only its literal prefix; an empty prefix is not a host. An IPv6 literal loses its brackets and port.
const hostOfUrl=raw=>{
 const host=raw.split('@').pop().split(/[${}%<]/)[0];
 const bracketed=/^\[([^\]]*)\]/.exec(host);
 return (bracketed?bracketed[1]:host.replace(/\.+$/,'').replace(/:\d*$/,'')).replace(/\.+$/,'').toLowerCase();
};
const hostsOf=line=>[...line.matchAll(URL_HOST)].map(m=>hostOfUrl(m[1])).filter(h=>h.length>0);
// RFC 5737 documentation addresses are placeholders, so a dotted-quad host in those ranges is allowed.
const documentationAddress=host=>/^\d{1,3}(\.\d{1,3}){3}$/.test(host)&&host.split('.').every(o=>Number(o)<=255)&&isAllowedPublic(host.split('.').map(Number));
const hostAllowed=host=>ALLOWED_HOSTS.has(host)||ALLOWED_DOMAINS.some(d=>host===d||host.endsWith('.'+d))||documentationAddress(host);
// A lockfile resolved value passes only if it parses as an https URL whose host is exactly the registry host, with no port or userinfo.
const lockResolvedAllowed=value=>{
 try{
  const url=new URL(value);
  return url.protocol==='https:'&&url.host===LOCK_REGISTRY_HOST&&url.username===''&&url.password==='';
 }catch{return false;}
};

// Expands an IPv6 literal (already validated by net.isIPv6, no zone) into eight 16-bit numbers.
const expandIPv6=addr=>{
 let s=addr;
 const v4=/(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
 if(v4)s=s.slice(0,v4.index)+((+v4[1]<<8)|+v4[2]).toString(16)+':'+((+v4[3]<<8)|+v4[4]).toString(16);
 const halves=s.split('::');
 const left=halves[0]?halves[0].split(':'):[];
 const right=halves.length>1&&halves[1]?halves[1].split(':'):[];
 const hextets=halves.length>1?[...left,...Array(8-left.length-right.length).fill('0'),...right]:left;
 return hextets.map(h=>parseInt(h,16));
};
// Returns PRIVATE_IPV6, PUBLIC_IPV6, or null for loopback, unspecified and 2001:db8::/32 addresses.
const ipv6Class=addr=>{
 const h=expandIPv6(addr);
 if(h.slice(0,5).every(x=>x===0)&&h[5]===0xffff){
  const v4=[h[6]>>8,h[6]&255,h[7]>>8,h[7]&255];
  if(v4[0]===127)return null;
  return isPrivate(v4)?'PRIVATE_IPV6':'PUBLIC_IPV6';
 }
 if((h[0]&0xfe00)===0xfc00||(h[0]&0xffc0)===0xfe80||(h[0]&0xffc0)===0xfec0)return 'PRIVATE_IPV6';
 if(h.every(x=>x===0)||(h.slice(0,7).every(x=>x===0)&&h[7]===1))return null;
 if(h[0]===0x2001&&h[1]===0x0db8)return null;
 return 'PUBLIC_IPV6';
};
// Only the listed range prefixes, spelled exactly as listed, are range notation such as fe80::/10. Any other /N is checked as an address (a ULA /48 is PRIVATE_IPV6).
const RANGE_NOTATIONS=new Set(['fc00::/7','fd00::/8','fe80::/10','fec0::/10','2001:db8::/32','::ffff:0:0/96','::/128','::1/128']);
const isRangeNotation=(addr,rest)=>{const p=/^\/(\d{1,3})(?!\d)/.exec(rest);return p!==null&&RANGE_NOTATIONS.has(addr+'/'+p[1]);};
const pathHostAllowed=(host,relPath)=>hostAllowed(host)||(AUDIO_CREDIT_PATHS.has(relPath)&&AUDIO_CREDIT_HOST.test(host))||(FONT_LICENSE_PATHS.has(relPath)&&FONT_LICENSE_HOST.test(host));
const bareHostAllowed=(host,relPath)=>pathHostAllowed(host,relPath)||host===LOCK_REGISTRY_HOST||BARE_HOST_SUFFIXES.some(s=>host.endsWith(s));
// Documents and config files are scanned whole; code files only through their string literals; other files not at all.
const bareHostSegments=(relPath,line)=>{
 const base=relPath.split('/').pop();
 const dot=base.lastIndexOf('.');
 const ext=dot<0?'':base.slice(dot).toLowerCase();
 if(WHOLE_LINE_EXT.has(ext))return [line];
 if(CODE_EXT.has(ext))return [...line.replace(/\$\{[^}]*\}/g,'').matchAll(STRING_LITERAL)].map(m=>m[0].slice(1,-1));
 return [];
};
const bareHostFound=(relPath,line)=>bareHostSegments(relPath,line).some(seg=>[...seg.matchAll(BARE_HOST)].some(m=>!bareHostAllowed(m[1].toLowerCase(),relPath)));

export const repoStrict=relPath=>STRICT_FILES.has(relPath)||STRICT_PREFIXES.some(p=>relPath.startsWith(p));

// Returns [{rule,path,line}]. The matched value is never included.
export function scanText(relPath,text,{strict=false,bundleDist=false}={}){
 const findings=[];
 const envFile=relPath.endsWith('.env.example')||relPath.endsWith('.service');
 const isLockfile=relPath.split('/').pop()==='package-lock.json';
 text.split(/\r?\n/).forEach((line,index)=>{
  const add=rule=>findings.push({rule,path:relPath,line:index+1});
  if(TOKEN.test(line))add('DISCORD_TOKEN_SHAPE');
  if(PRIVATE_KEY.test(line))add('PRIVATE_KEY');
  if(quads(line).some(isPrivate))add('PRIVATE_IPV4');
  if(envFile&&ENV_SECRET_LINE.test(line))add('ENV_SECRET_VALUE');
  if(isLockfile){
   const resolved=LOCK_RESOLVED.exec(line);
   if(resolved&&!lockResolvedAllowed(resolved[1]))add('LOCK_RESOLVED_HOST');
  }
  const v6=[];
  for(const m of line.matchAll(IPV6_CANDIDATE)){
   // A sentence dot is not part of the address, and a single leading colon belongs to the text before it.
   let addr=m[1].replace(/\.+$/,'');
   if(/^:[^:]/.test(addr))addr=addr.slice(1);
   if(!((addr.includes('::')||addr.split(':').length>=8)&&isIPv6(addr)))continue;
   if(isRangeNotation(addr,line.slice(m.index+m[0].length)))continue;
   v6.push(ipv6Class(addr));
  }
  if(v6.includes('PRIVATE_IPV6'))add('PRIVATE_IPV6');
  if(strict){
   if(quads(line).some(q=>!isAllowedPublic(q)))add('PUBLIC_IPV4');
   if(hostsOf(line).some(h=>!pathHostAllowed(h,relPath)))add('URL_HOST');
   if(v6.includes('PUBLIC_IPV6'))add('PUBLIC_IPV6');
   if(!isLockfile&&bareHostFound(relPath,line))add('BARE_HOST');
  }
  if(bundleDist&&DEV_PATH.test(line))add('DEV_PATH');
 });
 return findings;
}

// Reads each file under root; binary files (NUL byte in the first 8000 bytes) are counted and skipped.
export function scanFiles(root,relPaths,{isStrict=repoStrict,isBundleDist=()=>false}={}){
 let scanned=0,skippedBinary=0;const findings=[];
 for(const relPath of relPaths){
  const buffer=readFileSync(join(root,...relPath.split('/')));
  if(buffer.subarray(0,8000).includes(0)){skippedBinary++;continue;}
  scanned++;
  findings.push(...scanText(relPath,buffer.toString('utf8'),{strict:isStrict(relPath),bundleDist:isBundleDist(relPath)}));
 }
 return {scanned,skippedBinary,findings};
}

// Tracked files only. Other .env* names and data/ are excluded; a tracked .env.example is scanned.
export function trackedRepoFiles(root){
 const result=spawnSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024});
 if(result.status!==0)throw new Error('GIT_LS_FILES_FAILED');
 return result.stdout.split('\0').filter(Boolean).filter(relPath=>{
  const base=relPath.split('/').pop();
  if(base.startsWith('.env')&&base!=='.env.example')return false;
  return !(relPath.startsWith('data/')||relPath.startsWith('tests/fixtures/'));
 });
}

// Every regular file of a bundle, including node_modules. Symlinks are never followed.
export function bundleFiles(dir){
 const out=[];
 const walk=rel=>{
  for(const entry of readdirSync(join(dir,...rel.split('/').filter(Boolean)),{withFileTypes:true})){
   const next=rel?rel+'/'+entry.name:entry.name;
   if(entry.isSymbolicLink())continue;
   if(entry.isDirectory())walk(next);
   else if(entry.isFile())out.push(next);
  }
 };
 walk('');
 return out.sort();
}

export function scanBundle(dir){
 return scanFiles(dir,bundleFiles(dir),{isStrict:rel=>!rel.startsWith('node_modules/')&&rel!=='package-lock.json',isBundleDist:rel=>rel.startsWith('dist/')});
}

const isMain=process.argv[1]!==undefined&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(isMain){
 const args=process.argv.slice(2);
 const bundleArg=args.find(a=>a.startsWith('--bundle='));
 const pathsArg=args.find(a=>a.startsWith('--paths='));
 const wantRepo=args.includes('--repo')||(!bundleArg&&!pathsArg);
 const repoRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
 const report=result=>{
  const ok=result.findings.length===0;
  console.log(JSON.stringify({ok,scanned:result.scanned,findings:result.findings}));
  return ok?0:1;
 };
 let code=0;
 if(bundleArg)code=Math.max(code,report(scanBundle(resolve(bundleArg.slice('--bundle='.length)))));
 if(pathsArg){const dir=resolve(pathsArg.slice('--paths='.length));code=Math.max(code,report(scanFiles(dir,bundleFiles(dir),{isStrict:()=>true,isBundleDist:()=>true})));}
 if(wantRepo)code=Math.max(code,report(scanFiles(repoRoot,trackedRepoFiles(repoRoot),{isStrict:repoStrict,isBundleDist:()=>false})));
 process.exitCode=code;
}
