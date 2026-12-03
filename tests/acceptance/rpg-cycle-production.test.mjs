// Ticket 9.9: the whole RPG cycle on the compiled production entry, with a planned restart or a crash
// in the middle of every step and the snapshot, the Discord replies and the hero window compared at every checkpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {fixture,root} from '../helpers.mjs';
import {runRpgCycle} from './rpg-cycle-driver.mjs';

test('9.9 production RPG cycle: natural victories, levels, talents and respecs, active and passive achievements, defeat and a new run with the legacy, restarted in every step',{timeout:600000},async()=>{
 const dir=fixture();let report;
 try{report=await runRpgCycle({repo:root,workDir:join(dir,'rpg-cycle')});}
 catch(error){writeFileSync(join(dir,'rpg-cycle-report.json'),JSON.stringify(error.report??null,null,1));throw new Error(error.message+'\nreport: '+join(dir,'rpg-cycle-report.json'));}
 writeFileSync(join(dir,'rpg-cycle-report.json'),JSON.stringify(report,null,1));
 // Evidence copy (9.9 EVIDENCE.md): the same report without the full snapshots, which stay in the fixture report above.
 if(process.env.FD_RPG_CYCLE_REPORT)writeFileSync(process.env.FD_RPG_CYCLE_REPORT,JSON.stringify({...report,views:report.views.map(({snapshot,...v})=>({...v,snapshotSeq:snapshot.seq,serverWallMs:snapshot.serverWallMs}))},null,1));
 assert.equal(report.hardChecksPass,true);assert.ok(report.checks.every(c=>c.ok));
 assert.deepEqual(report.restarts.map(r=>[r.label.split(' ')[0],r.kind]),[['R1','crash'],['R2','planned'],['R3','crash'],['R4','crash'],['R5','planned'],['R6','crash']]);
 // Only R3 crashes with unsaved work (the take after the hold); every other point is at or right after a save.
 assert.deepEqual(report.restarts.filter(r=>r.lostSinceSave).map(r=>r.label.split(' ')[0]),['R3']);
 assert.deepEqual(report.views.map(v=>[v.label,v.view.free,v.view.earned,v.view.taken]),[
  ['joined',0,0,[]],
  ['wave 3 Preparation, level 3',2,2,[]],
  ['second talent after the free respec',1,2,['Плечом к плечу']],
  ['talent taken after the crash, title set',1,2,['Плечом к плечу']],
  ['new run, wave 1 Preparation',0,0,[]],
  ['new run after its first victory',1,1,[]],
 ]);
 assert.equal(report.launches.length,7);
});
