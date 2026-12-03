// Test-only fixture server for real-browser spectator checks. It serves dist/public and
// declared fixture snapshots; it is never imported by product code.
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {join,resolve,extname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {moduleAt} from '../helpers.mjs';
import {spectatorFixtures} from '../spectator-fixture.mjs';

const portArg=process.argv.find(arg=>arg.startsWith('--port='));
const port=portArg?Number(portArg.slice('--port='.length)):18161;
const effectsMode=process.argv.includes('--effects=true');
const {home:declaredHome,td:declaredTd}=await spectatorFixtures();
const isPublicSnapshot=effectsMode?(await moduleAt('src/shared/validation.ts')).isPublicSnapshot:null;
const fixtures={home:declaredHome,td:declaredTd};
const item=(id,ownerId,ownerName,catalogId,name,category,condition,equipped,usable)=>({id,ownerId,ownerName,catalogId,name,category,condition,equipped,usable,starter:false});
const personalItem=item('fixture_personal_ira','p_hero','Ира','pistol','Пистолет Иры','weapon',91,true,true);
const rescuedItem=item('fixture_rescued_maxim','p_off','Максим','fixture_kit','Набор Максима','gear',76,false,false);
const storedItem=item('fixture_stored_ira','p_hero','Ира','armor','Броня Иры','armor',88,false,false);
const assertUniqueInventoryLocations=snapshot=>{
 const locations=[];
 for(const player of snapshot.players){
  for(const [section,items] of [['inventory',player.inventory],['rescuedItems',player.rescuedItems],['storedItems',player.storedItems]])for(const record of items)locations.push({id:record.id,location:`${player.id}:${section}`});
 }
 for(const bag of snapshot.bags)for(const record of bag.items)locations.push({id:record.id,location:`bag:${bag.id}`});
 const seen=new Map();
 for(const record of locations){if(seen.has(record.id))throw new Error('fixture_item_duplicate_location');seen.set(record.id,record.location);}
};
if(effectsMode){
 const hero=fixtures.home.players.find(player=>player.id==='p_hero');
 if(!hero)throw new Error('fixture_player_missing');
 hero.inventory=[personalItem];hero.weapon=personalItem;hero.rescuedItems=[rescuedItem];hero.storedItems=[storedItem];

 const hospitalized=fixtures.home.players.find(player=>player.lifeState==='hospitalized');
 if(hospitalized){hospitalized.hp=0;hospitalized.deployed=false;hospitalized.position=null;}
 assertUniqueInventoryLocations(fixtures.home);
}

const root=resolve('dist/public');
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.json':'application/json; charset=utf-8'};
let current='home';
let seq=1000;
const clients=new Set();
let cachedFrame=null;
const newState=(now)=>({epoch:`fixture-${randomUUID()}`,startedAt:now,lastWallMs:now-1,nextEventAt:now+600,step:0,eventSerial:0,events:[],lastProgressAt:now,constructionRemaining:null,upgradeRemaining:null,frostLevel:1,resetAfterCompletion:false});
let state=newState(Date.now());
const resetState=(now=Date.now())=>{seq=1000;state=newState(now);cachedFrame=null;for(const ws of clients)if(ws.readyState===ws.OPEN)ws.close(1001,'fixture epoch reset');};
const cloneCurrent=()=>structuredClone(fixtures[current]);
const fixtureError=(res,status=500)=>{console.error('fixture_error fixture_snapshot_invalid');if(res)send(res,status,'application/json; charset=utf-8',JSON.stringify({error:'fixture_snapshot_invalid'}));};
const eventFor=(snapshot,step,now)=>{
 const enemy=id=>snapshot.enemies.find(candidate=>candidate.id===id);
 const tower=id=>snapshot.towers.find(candidate=>candidate.id===id);
 const hero=snapshot.players.find(candidate=>candidate.id==='p_hero'&&candidate.lifeState==='alive'&&candidate.deployed&&candidate.position);
 const sourceByStep=['tower_fire','tower_frost','p_hero','p_hero','p_hero','p_hero','p_hero'][step];
 const targetByStep=['enemy_runner','enemy_fighter','enemy_brute','enemy_frost-resistant','p_hero','tower_trap','tower_frost'][step];
 const source=sourceByStep==='p_hero'?hero:tower(sourceByStep);
 const target=step<4?enemy(targetByStep):step===4?hero:tower(targetByStep);
 if(!source||!target)throw new Error('fixture_effect_actor_missing');
 let kind,text,amount=0,position;
 if(step<=2){kind='shot';text=step===0?'ДЕМО: выстрел огненной башни':'ДЕМО: выстрел башни/защитника';position=sourceByStep==='p_hero'?{...source.position}:{x:source.cell.x+.5,y:source.cell.y+.5};}
 else if(step===3){kind='hit';text='ДЕМО: визуальная отметка попадания, без изменения HP';position={...target.position};}
 else if(step===4){kind='heal';text='ДЕМО: маркер лечения, amount 0, без изменения HP';position={...hero.position};}
 else if(step===5){kind='build';text='ДЕМО: строительство ловушки, только состояние fixture';position={x:target.cell.x+.5,y:target.cell.y+.5};}
 else{kind='build';text='ДЕМО: улучшение башни, только состояние fixture';position={x:target.cell.x+.5,y:target.cell.y+.5};}
 return {id:`${state.epoch}-fx-${++state.eventSerial}`,gameMs:snapshot.gameMs,wallMs:now,mapId:snapshot.map.id,phaseId:snapshot.run.phaseId,kind,sourceId:sourceByStep,targetId:targetByStep,position,amount,text,style:null};
};
const advanceEffects=(snapshot,now)=>{
 const delta=Math.max(0,now-state.lastProgressAt);state.lastProgressAt=now;
 snapshot.sessionEpoch=state.epoch;
 snapshot.seq=++seq;
 snapshot.serverWallMs=now;
 if(current==='td'){
  snapshot.gameMs=Math.max(0,now-state.startedAt);
  snapshot.paused=false;snapshot.pauseReasons=[];snapshot.speed=1;
  snapshot.run.phaseElapsedGameMs=snapshot.gameMs;
 }else{
  snapshot.paused=true;snapshot.pauseReasons=['admin'];
  const elapsed=Math.max(0,now-state.startedAt);
  for(const player of snapshot.players)if(player.lifeState==='hospitalized'){
   player.hospitalRemainingWallMs=Math.max(0,500000-elapsed);
   player.recoveryReady=player.hospitalRemainingWallMs===0;
  }
 }
 if(current==='td'){
  const trap=snapshot.towers.find(tower=>tower.id==='tower_trap');
  const frost=snapshot.towers.find(tower=>tower.id==='tower_frost');
  if(state.constructionRemaining!==null){state.constructionRemaining=Math.max(0,state.constructionRemaining-delta);if(state.constructionRemaining===0)state.constructionRemaining=null;}
  if(state.upgradeRemaining!==null){state.upgradeRemaining=Math.max(0,state.upgradeRemaining-delta);if(state.upgradeRemaining===0){state.upgradeRemaining=null;state.frostLevel=Math.min(3,state.frostLevel+1);if(state.frostLevel===3)state.resetAfterCompletion=true;}}
  if(trap)trap.constructionRemainingGameMs=state.constructionRemaining;
  if(frost){frost.level=state.frostLevel;frost.upgradeRemainingGameMs=state.upgradeRemaining;}
  if(now>=state.nextEventAt){
   const step=state.step++%7;
   const event=eventFor(snapshot,step,now);
   if(step===5&&trap&&state.constructionRemaining===null)state.constructionRemaining=1400;
   if(step===6&&frost&&state.upgradeRemaining===null&&state.frostLevel<3)state.upgradeRemaining=1400;
   state.events.push(event);if(state.events.length>32)state.events.splice(0,state.events.length-32);
   state.nextEventAt=now+600;
  }
  if(trap)trap.constructionRemainingGameMs=state.constructionRemaining;
  if(frost){frost.level=state.frostLevel;frost.upgradeRemainingGameMs=state.upgradeRemaining;}
 }
 snapshot.events=structuredClone(state.events);
 assertUniqueInventoryLocations(snapshot);
 if(!isPublicSnapshot(snapshot))throw new Error('fixture_snapshot_invalid');
 return snapshot;
};
const publishFrame=()=>{
 const now=Math.max(Date.now(),state.lastWallMs+1);
 if(current==='td'&&state.resetAfterCompletion)resetState(now);
 state.lastWallMs=now;
 cachedFrame=advanceEffects(cloneCurrent(),now);
 return cachedFrame;
};
const frame=()=>{
 if(effectsMode)return structuredClone(cachedFrame??publishFrame());
 return {...fixtures[current],seq:++seq,serverWallMs:Date.now()};
};
const send=(res,status,type,body)=>{const headers={'content-type':type,'cache-control':'no-store'};if(effectsMode)headers['x-spectator-fixture-mode']='synthetic-effects';res.writeHead(status,headers);res.end(body);};
const fileFor=path=>{if(path==='/')return join(root,'index.html');if(path==='/main.js')return join(root,'main.js');if(path==='/styles.css')return join(root,'styles.css');if(path.startsWith('/art/')){const name=path.slice('/art/'.length);if(!/^[A-Za-z0-9._-]+$/.test(name)||name.includes('..'))return null;if(!['.png','.json'].includes(extname(name)))return null;return join(root,'art',name);}return null;};
const server=createServer((req,res)=>{
 const url=new URL(req.url??'/','http://127.0.0.1');const path=url.pathname;
 if(req.method!=='GET'){send(res,405,'text/plain; charset=utf-8','method not allowed');return;}
 if(path==='/api/snapshot'){try{send(res,200,'application/json; charset=utf-8',JSON.stringify(frame()));}catch{fixtureError(res);}return;}
 if(path==='/fixture/home'||path==='/fixture/td'){current=path.slice('/fixture/'.length);if(effectsMode)resetState();send(res,200,'text/plain; charset=utf-8','ok');return;}
 const file=fileFor(path);if(!file||!existsSync(file)){send(res,404,'text/plain; charset=utf-8','not found');return;}
 send(res,200,TYPES[extname(file)]??'application/octet-stream',readFileSync(file));
});
const wss=new WebSocketServer({noServer:true});
server.on('upgrade',(req,socket,head)=>{const url=new URL(req.url??'/','http://127.0.0.1');if(url.pathname!=='/api/stream'){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>{clients.add(ws);ws.on('message',()=>{});ws.on('close',()=>clients.delete(ws));ws.on('error',()=>clients.delete(ws));try{ws.send(JSON.stringify({type:'snapshot',snapshot:frame()}));}catch{console.error('fixture_error fixture_snapshot_invalid');ws.close(1011,'fixture snapshot invalid');}});});
const timer=setInterval(()=>{
 if(effectsMode){
  try{const payload=JSON.stringify({type:'snapshot',snapshot:publishFrame()});for(const ws of clients)if(ws.readyState===ws.OPEN)ws.send(payload);}
  catch{console.error('fixture_error fixture_snapshot_invalid');for(const ws of clients)if(ws.readyState===ws.OPEN)ws.close(1011,'fixture snapshot invalid');}
  return;
 }
 for(const ws of clients)if(ws.readyState===ws.OPEN){try{ws.send(JSON.stringify({type:'snapshot',snapshot:frame()}));}catch{console.error('fixture_error fixture_snapshot_invalid');ws.close(1011,'fixture snapshot invalid');}}
},effectsMode?200:1000);
timer.unref?.();
server.listen(port,'127.0.0.1',()=>{console.log(`fixture server http://127.0.0.1:${port} mode=${effectsMode?'synthetic-effects':'static'} cadence=${effectsMode?'200ms frames / 600ms events':'1000ms frames'}`);});
