import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {adminFixture} from '../admin-helpers.mjs';
import {adminHttp} from '../admin-http-helpers.mjs';
import {moduleAt} from '../helpers.mjs';
const {BattleLogStore}=await moduleAt('src/infrastructure/battle-log-store.ts');

const STATS={tdKilled:0,tdLeaked:30,hdKilled:14,adminResolved:0,damage:17141,healing:2317,revives:2,gearReturned:0,gearLost:13,rewards:{},teamReserve:0};
const STATE={core:{hp:3500,maxHp:3500},walls:{count:0,hp:0,maxHp:0},towers:[],forts:[],enemies:[],players:[]};
// Times are recent: the store prunes rows older than 14 days on every save.
const NOW=Date.now();
function log(over={}){return {version:1,runId:'run_http1234',waveId:'wave_http',wave:12,testMode:false,startedWallMs:NOW-60000,startedGameMs:0,updatedWallMs:NOW,endedWallMs:NOW,outcome:'defeat',complete:true,restarts:0,gaps:0,droppedEvents:0,players:[],difficulty:null,phases:[{phase:'td-build',phaseId:'ph_1',wallMs:1000,t:0,state:STATE}],tdOutcome:null,final:STATE,stats:STATS,events:[],damage:[],totals:[{source:'враг:runner',target:'ядро',amount:250,count:1}],...over};}

test('admin battle routes: session, list, JSON, text, 404 and 400',async()=>{
 const f=await adminFixture(),dir=mkdtempSync(join(tmpdir(),'battle-log-http-'));
 const store=new BattleLogStore(join(dir,'battle-logs.sqlite'),()=>Date.now());
 store.save(log());
 const h=await adminHttp({...f,extras:{battles:store}});
 try{
  const anonymous=await h.get('/api/admin/battles',false);
  assert.equal(anonymous.status,401);
  const list=await h.get('/api/admin/battles');
  assert.equal(list.status,200);assert.equal(list.body.battles[0].waveId,'wave_http');assert.equal(list.body.battles[0].outcome,'defeat');
  const json=await h.get('/api/admin/battles/wave_http');
  assert.equal(json.status,200);assert.equal(json.body.wave,12);assert.equal(json.body.totals[0].amount,250);
  const text=await fetch(h.origin+'/api/admin/battles/wave_http.txt',{headers:{Cookie:h.cookie,Connection:'close'}});
  assert.equal(text.status,200);assert.match(text.headers.get('content-type'),/^text\/plain; charset=utf-8/);
  assert.match(await text.text(),/^Бой: волна 12, забег http1234 — поражение/);
  const unknown=await h.get('/api/admin/battles/unknown_wave');
  assert.equal(unknown.status,404);assert.equal(unknown.body.message,'Бой не найден.');
  const invalid=await h.get('/api/admin/battles/.txt');
  assert.equal(invalid.status,400);
 }finally{
  await h.close();store.close();rmSync(dir,{recursive:true,force:true});
 }
});
