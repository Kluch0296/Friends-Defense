// Local disposable operator acceptance surface. No .env, saves, real identity
// maps, Discord adapter, substitute UI or production-only test endpoint.
import {parseArgs} from 'node:util';
import {mkdtempSync,readFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {moduleAt} from '../helpers.mjs';
import {port} from './production-harness.mjs';
const {values}=parseArgs({options:{port:{type:'string'},initial:{type:'string',default:'empty'},token:{type:'string'},'test-mode-off':{type:'boolean',default:false}}});
const presets=['empty','solo','ten','td','hero'];
if(!presets.includes(values.initial))throw Error('initial must be empty, solo, ten, td or hero');
const p=values.port===undefined?await port():Number(values.port);
if(!Number.isSafeInteger(p)||p<1||p>65535)throw Error('Invalid localhost port');
const token=values.token??'synthetic-browser-'+randomUUID(),origin='http://127.0.0.1:'+p;
if(token.length<16)throw Error('Use a disposable synthetic token of at least 16 characters');
const {SQLiteStore}=await moduleAt('src/infrastructure/sqlite-store.ts');
const {createEngine,gameplayDomains}=await moduleAt('tests/foundation-exports.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {buildHelpReference}=await moduleAt('src/application/help-reference.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
mkdirSync(resolve('test-results'),{recursive:true});
const directory=mkdtempSync(join(resolve('test-results'),'admin-browser-'));
const store=new SQLiteStore(join(directory,'synthetic.sqlite'));
const clock={wallNow:()=>Date.now(),monotonicNow:()=>performance.now()};
const engine=await createEngine({store,config,clock,testMode:true,domains:gameplayDomains()});
let sequence=0;
async function command(operation){const s=engine.publicSnapshot(),result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:browser-prepare-'+ ++sequence,receivedWallMs:Date.now(),expected:{mapId:s.map.id,phaseId:s.run.phaseId}},operation);if(!result.ok)throw Error('Synthetic preparation refused: '+result.code);}
await command({type:'admin-time',paused:true});
if(values.initial!=='empty')await command({type:'admin-scenario',scenario:values.initial==='solo'?'solo-defense':'ten-players'});
if(values.initial==='td')await command({type:'admin-phase',action:'td'});
if(values.initial==='hero')await command({type:'admin-phase',action:'hero'});
if(values['test-mode-off'])await command({type:'admin-test-mode',enabled:false});
const http=await startHttp(engine,{host:'127.0.0.1',port:p,publicOrigin:origin,adminToken:token,cookieSecure:false},resolve('dist/public'),config.limits,undefined,{helpJson:JSON.stringify(buildHelpReference(config))});
let closing=false;
const pump=setInterval(()=>{void engine.advance(clock.wallNow(),clock.monotonicNow()).catch(()=>{console.error('Synthetic fixture advance failed');void stop(1);});},50);
async function stop(code=0){if(closing)return;closing=true;clearInterval(pump);await http.close();await engine.close();process.exitCode=code;}
process.once('SIGINT',()=>{void stop();});process.once('SIGTERM',()=>{void stop();});
console.log(JSON.stringify({fixture:'disposable protected administration',url:origin+'/admin',syntheticToken:token,initial:values.initial,testMode:engine.publicSnapshot().testMode,paused:true,directory,stop:'Ctrl+C (or terminate this fixture process); never production'}));
