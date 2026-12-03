import {build} from 'esbuild';import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';import {resolve,join} from 'node:path';import {pathToFileURL} from 'node:url';import {randomUUID} from 'node:crypto';
export const root=resolve('.');export const resultsDir=join(root,'test-results');mkdirSync(resultsDir,{recursive:true});
export function fixture(){return mkdtempSync(join(resultsDir,'fixture-'));}
// One esbuild bundle and one import per entry path per test file; a failed build is not cached.
const modules=new Map();
export function moduleAt(relative){if(!modules.has(relative)){const pending=(async()=>{const directory=fixture();const output=join(directory,'module.mjs');await build({entryPoints:[join(root,relative)],outfile:output,bundle:true,platform:'node',format:'esm',target:'node24',packages:'external'});return import(pathToFileURL(output).href);})();modules.set(relative,pending);pending.catch(()=>modules.delete(relative));}return modules.get(relative);}
export function shopTeleport(snapshot,playerId=snapshot.players[0].id){
 const {cell}=snapshot.map.stations.find(station=>station.kind==='shop');
 return {type:'admin-player-teleport',playerId,cell};
}

export const secret='synthetic-admin-'+randomUUID();
export function environment(dir,port,extra=''){const filename=join(dir,'synthetic-fixture.env');writeFileSync(filename,'ADMIN_TOKEN='+secret+'\nDISCORD_TOKEN=\nHOST=127.0.0.1\nPORT='+port+'\nDATA_DIR='+JSON.stringify(dir)+'\nPUBLIC_ORIGIN=http://127.0.0.1:'+port+'\nCOOKIE_SECURE=false\n'+extra);return filename;}
export async function waitFor(check,timeout=15000){const start=Date.now();while(Date.now()-start<timeout){try{const value=await check();if(value)return value;}catch{}await new Promise(r=>setTimeout(r,50));}throw new Error('Timed out');}

// Ignore clock samples while preserving the effective inactivity age during an admin pause.
export function worldWithoutWallClock(world){
 const copy=structuredClone(world);
 if(copy.adminPaused)copy.players=copy.players.map(({lastEngagementWallMs,manualPassiveSinceWallMs,...player})=>({
  ...player,inactiveElapsedWallMs:copy.lastObservedWallMs-lastEngagementWallMs,
  ...(manualPassiveSinceWallMs===undefined?{}:{manualPassiveElapsedWallMs:copy.lastObservedWallMs-manualPassiveSinceWallMs}),
 }));
 delete copy.lastObservedWallMs;
 return copy;
}

// Inject only after the store has validated its baseline and acquired the transaction gate.
// A real SQLite trigger fires, then ROLLBACK removes this test-owned schema object.
export function sqliteTriggerFault(store,definition){const db=store.db,prepare=db.prepare.bind(db);let armed=true,fired=0;db.function('fixture_fault_marker',()=>{fired++;return 0;});db.prepare=sql=>{if(armed&&sql.startsWith('INSERT INTO world ')){assertTransaction();armed=false;db.exec(definition.replace(' BEGIN ',' BEGIN SELECT fixture_fault_marker(); '));}return prepare(sql);};function assertTransaction(){if(!db.isTransaction)throw Error('FAULT_OUTSIDE_TRANSACTION');}return ()=>fired;}

// One commit of a whole world for tests (8.3b TB4): the world is the checkpoint; every insert list is empty unless given.
export function commitWorld(store,world,{expectedRevision=store.load().checkpoint?.revision??0,identityInserts=[],receiptInserts=[],custodyInserts=[],auditInserts=[],saveKind}={}){return store.commit({expectedRevision,checkpoint:{stateVersion:1,world,savedWallMs:world.lastObservedWallMs,gameMs:world.gameMs},identityInserts,receiptInserts,custodyInserts,auditInserts,...(saveKind===undefined?{}:{saveKind})});}

// Finished camp tasks seen in the world (8.3b V1, reward rows are gone): track(store) watches the committed worlds and rows lists, in
// the old row shape, each train or mine task that left its player at or after its due time (a cancel or a leave happens before it).
// The amounts are the player's resource and total-XP gains (level-ups folded back) between the two worlds; the coin row carries the
// team reserve before and after.
export function taskPayouts(cfg){
 const rows=[];let last=null;const totalXp=p=>{let t=p.xp;for(let l=1;l<p.level;l++)t+=cfg.progression.nextLevelXpFactor*l;return t;};
 const observe=w=>{if(last)for(const p of w.players){const q=last.players.find(x=>x.id===p.id),t=q?.task;if(!t||(t.kind!=='train'&&t.kind!=='mine')||t.dueGameMs===null||p.task?.id===t.id)continue;
  const skill=['shooting','endurance','medicine'].find(s=>t.output.skillRanks[s]);
  if(t.kind==='train'?!(skill&&p.skills[skill]>q.skills[skill]):w.gameMs<t.dueGameMs)continue;
  const row=(suffix,unit,amount,reserve=[0,0])=>({eventId:'task:'+t.id+':'+suffix,kind:'task',unit,amount,shares:[{playerId:p.id,amount}],reserveBefore:reserve[0],reserveAfter:reserve[1]});
  rows.push(row(t.kind==='train'?(skill?'train-'+skill:'train'):'mine','none',0));
  for(const unit of ['coins','ore','medkits']){const d=p.resources[unit]-q.resources[unit];if(d>0)rows.push(row(unit,unit,d,unit==='coins'?[last.teamReserve,w.teamReserve]:[0,0]));}
  const dx=totalXp(p)-totalXp(q);if(dx>0)rows.push(row('xp','xp',dx));}
  last=structuredClone(w);};
 return {rows,track:s=>{last=structuredClone(s.load().checkpoint?.world??null);const commit=s.commit.bind(s);s.commit=b=>{const r=commit(b);observe(b.checkpoint.world);return r;};return s;}};
}
