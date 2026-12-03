import {spawn} from 'node:child_process';import {createServer,connect} from 'node:net';import {once} from 'node:events';import {writeFileSync,existsSync,readFileSync} from 'node:fs';import {join,dirname} from 'node:path';import {moduleAt,waitFor,secret,root} from '../helpers.mjs';
const {simulatorAddress}=await moduleAt('src/adapters/simulator.ts');
export async function port(){const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const p=server.address().port;await new Promise(r=>server.close(r));return p;}
export function launch(file,trusted=true){const access=join(dirname(file),'synthetic access fixture.json');if(!existsSync(access))writeFileSync(access,'{"allowedUserIds":[]}');const child=spawn(process.execPath,['dist/main.js','--config-env='+file,'--discord-access-file='+access,'--discord-register-timeout-ms=60000',...(trusted?['--trusted-simulator']:[])],{cwd:root,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'inherited-private-discord-sentinel',ADMIN_TOKEN:'inherited-private-admin-sentinel'.repeat(2)}});let log='';child.stdout.on('data',d=>{log+=d;});child.stderr.on('data',d=>{log+=d;});return {child,log:()=>log};}
export async function halt(instance){if(instance.child.exitCode!==null||instance.child.signalCode!==null)return;instance.child.kill();await once(instance.child,'exit');}
// A request settles once its connection has closed: with the reply, or with an error when the server closed it without one (the
// simulator drops a connection over its cap of 16). Settling after the close keeps a finished request from holding a slot (8.3a P6).
export async function send(dir,{actor='private_actor',receipt='receipt',command='!старт',token=secret,...rest}={}){return new Promise((resolve,reject)=>{const socket=connect(simulatorAddress(dir));let buffer='',reply;socket.setTimeout(5000);socket.on('connect',()=>socket.write(JSON.stringify({actor,receipt,command,token,...rest})+'\n'));socket.on('data',data=>{buffer+=data;if(reply===undefined&&buffer.includes('\n')){reply=JSON.parse(buffer.split('\n')[0]);socket.end();}});socket.on('error',reject);socket.on('timeout',()=>{socket.destroy();reject(new Error('timeout'));});socket.on('close',()=>reply===undefined?reject(new Error('SIMULATOR_CLOSED_WITHOUT_REPLY')):resolve(reply));});}
export async function ready(instance,url){let h;try{h=await waitFor(async()=>{if(instance.child.exitCode!==null||instance.child.signalCode!==null)return {exited:true};const response=await fetch(url+'/api/health');const health=await response.json();return health.ready?health:null;},45000);}catch(error){throw new Error(error.message+'; main log: '+instance.log());}if(h.exited)throw new Error('main exited '+instance.child.exitCode+'/'+instance.child.signalCode+'; main log: '+instance.log());return h;}
export async function crash(instance){if(instance.child.exitCode!==null||instance.child.signalCode!==null)return;instance.child.kill('SIGKILL');await once(instance.child,'exit');}

// !актив/!пассив are gone: acceptance steps that used them to pause or resume the world set the activity through the admin HTTP
// operation instead (login with the fixture token, one request). The player is found by index, by name or by id.
async function adminTarget(url,{player=0,name,playerId}){
 if(playerId!==undefined)return {id:playerId,view:null};
 const view=await (await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
 const target=name===undefined?view.players[player]:view.players.find(p=>p.name===name);
 if(!target)throw new Error('ADMIN_PLAYER_NOT_FOUND');
 return {id:target.id,view};
}
// The admin login is rate limited (429), so one session per server and token is reused; a lost session (a restart, an expiry) logs in again.
const adminSessions=new Map();
async function adminSession(url,token,fresh){
 const key=url+'|'+token;
 if(!fresh&&adminSessions.has(key))return adminSessions.get(key);
 const login=await fetch(url+'/api/admin/login',{method:'POST',headers:{Origin:url,'Content-Type':'application/json'},body:JSON.stringify({token}),signal:AbortSignal.timeout(5000)});
 if(login.status!==200)throw new Error('ADMIN_LOGIN_FAILED '+login.status+' '+(await login.text()).slice(0,200));
 const {csrfToken}=await login.json(),session={cookie:login.headers.get('set-cookie').split(';')[0],csrfToken};
 adminSessions.set(key,session);return session;
}
export async function adminCommand(url,operation,{token=secret,requestId,expected}={}){
 let attempt=0,fresh=false;
 for(;;){
  const session=await adminSession(url,token,fresh);
  const response=await fetch(url+'/api/admin/command',{method:'POST',headers:{Origin:url,Cookie:session.cookie,'X-CSRF-Token':session.csrfToken,'Content-Type':'application/json'},body:JSON.stringify({requestId,operation,...(expected?{expected}:{})}),signal:AbortSignal.timeout(5000)});
  if(response.status===401&&!fresh){fresh=true;continue;}
  const body=await response.json();
  // The admin actor shares the per-actor command bucket (4 per second, burst 8); a refused call was not executed, so it is retried after a pause.
  if(body?.code==='RATE_LIMITED'&&attempt<12){attempt++;await new Promise(r=>setTimeout(r,400));continue;}
  return body;
 }
}
export async function adminActivity(url,mode,{player=0,name,playerId,token=secret,requestId='activity-'+mode+'-'+Date.now()+'-'+Math.random().toString(16).slice(2)}={}){
 const target=await adminTarget(url,{player,name,playerId});
 return adminCommand(url,{type:'admin-player-activity',playerId:target.id,mode},{token,requestId});
}
// cf7ba15: a hero walks to a structure before building, upgrading or repairing. A production test about the work itself (a kill reward, an
// exact refund) stands the hero on the target cell, or the first free cell next to it, with an admin teleport.
export async function adminTeleport(url,cell,{player=0,name,playerId,token=secret,requestId='teleport-'+Date.now()+'-'+Math.random().toString(16).slice(2)}={}){
 const target=await adminTarget(url,{player,name,playerId});
 const view=target.view??await (await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
 const expected={mapId:view.map.id,phaseId:view.run.phaseId};
 let last;
 for(const [i,c] of [cell,{x:cell.x,y:cell.y-1},{x:cell.x-1,y:cell.y},{x:cell.x+1,y:cell.y},{x:cell.x,y:cell.y+1}].entries()){
  last=await adminCommand(url,{type:'admin-player-teleport',playerId:target.id,cell:c},{token,requestId:requestId+'-'+i,expected});
  if(last.ok)return last;
 }
 return last;
}

// cf7ba15: before a tower, trap or fort command (or an upgrade with a cell) the hero is stood on the target through the admin API, so the
// production test measures the work and not the walk. Works from the env file the test already passes to the simulator CLI.
const STRUCTURE_COMMAND=/^!(?:башня\s+\S+|шипы|ловушка|мороз|огонь|пулемёт|улучшить|укрепление\s+\S+|баррикада|турель)\s+([А-ЯЁа-яё]+\d+)\s*$/u;
export async function standForStructureCommand(envFile,who,command){
 const match=STRUCTURE_COMMAND.exec(command);
 if(!match)return null;
 const env=readFileSync(envFile,'utf8'),url='http://127.0.0.1:'+/^PORT=(\d+)/m.exec(env)[1],token=/^ADMIN_TOKEN=(.*)$/m.exec(env)[1].trim();
 const {parseCoordinate}=await moduleAt('src/shared/coordinates.ts');
 const view=await (await fetch(url+'/api/snapshot',{signal:AbortSignal.timeout(5000)})).json();
 const cell=parseCoordinate(match[1],view.map.width,view.map.height);
 if(!cell||cell.code)return null;
 return adminTeleport(url,cell,{...who,token});
}
