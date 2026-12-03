// New spikes and traps require a route cell.
import test from 'node:test';
import assert from 'node:assert/strict';
import {tdHarness,td} from '../td-settlement-helpers.mjs';
import {moduleAt} from '../helpers.mjs';
import {arriving} from '../structure-work-helpers.mjs';
const {validateWorld}=await moduleAt('src/domain/state.ts');
const {ROAD_TOWER_KINDS,isRoadTowerCell,towerBuildCellAllowed,towerCellAllowed,towerCellCapacity}=await moduleAt('src/shared/tower-cells.ts');
const tdPlayerCommand=arriving(td.tdPlayerCommand);

test('new ground defences require a route cell while previously built ones can still be loaded beside it',async()=>{
 const f=await tdHarness({players:1,enemies:1});
 try{
  const map=structuredClone(f.baseline.map),route=map.routes[0],road=route.cells[Math.floor(route.cells.length/2)],free=map.buildable[0];
  assert.deepEqual([...ROAD_TOWER_KINDS],['spikes','trap']);
  assert.equal(isRoadTowerCell(map,road),true);assert.equal(isRoadTowerCell(map,route.spawn),false);assert.equal(isRoadTowerCell(map,route.finish),false);assert.equal(isRoadTowerCell(map,free),false);
  for(const kind of ['spikes','trap']){assert.equal(towerCellAllowed(map,kind,road),true,kind+' on the road');assert.equal(towerCellAllowed(map,kind,free),true,kind+' beside it');assert.equal(towerCellAllowed(map,kind,route.spawn),false,kind+' not on the entrance');assert.equal(towerCellAllowed(map,kind,route.finish),false,kind+' not on the exit');}
  for(const kind of ['frost','fire','machinegun','ballista','mortar','arc','beacon','watchtower']){assert.equal(towerCellAllowed(map,kind,road),false,kind+' not on the road');assert.equal(towerCellAllowed(map,kind,free),true,kind+' on a building cell');}
  assert.equal(towerBuildCellAllowed(map,'spikes',road),true);
  assert.equal(towerBuildCellAllowed(map,'spikes',free),false);
  assert.equal(towerBuildCellAllowed(map,'spikes',route.spawn),false);
  assert.equal(towerBuildCellAllowed(map,'spikes',route.finish),false);
  assert.equal(towerBuildCellAllowed(map,'trap',free),false);
  const roadCells=new Set(map.routes.flatMap(r=>r.cells.map(c=>c.x+','+c.y)));
  assert.ok(towerCellCapacity(map)>map.buildable.length&&towerCellCapacity(map)<=map.buildable.length+roadCells.size);
 }finally{await f.close?.();}
});

test('a hero may order spikes and a trap onto the road; any other tower is still refused there and the world stays valid',async()=>{
 const f=await tdHarness({players:2,enemies:1});
 try{
  const w=structuredClone(f.baseline),[a,b]=w.players,route=w.map.routes[0],road=route.cells[Math.floor(route.cells.length/2)],next=route.cells[Math.floor(route.cells.length/2)+1];
  a.resources.coins=b.resources.coins=1000;a.resources.ore=b.resources.ore=100;a.skills.construction=b.skills.construction=20;
  const spikes=tdPlayerCommand(w,a,{type:'build-tower',kind:'spikes',cell:{...road}},'road-spikes',f.config);
  assert.equal(spikes.ok,true,spikes.message);assert.equal(spikes.code,'TOWER_BUILDING');
  const trap=tdPlayerCommand(w,b,{type:'build-tower',kind:'trap',cell:{...next}},'road-trap',f.config);
  assert.equal(trap.ok,true,trap.message);
  validateWorld(w,f.config);
  const offRoad=tdPlayerCommand(w,b,{type:'build-tower',kind:'spikes',cell:{...w.map.buildable[0]}},'off-road-spikes',f.config);
  assert.equal(offRoad.code,'NOT_BUILDABLE');
  const offRoadTrap=tdPlayerCommand(w,b,{type:'build-tower',kind:'trap',cell:{...w.map.buildable[0]}},'off-road-trap',f.config);
  assert.equal(offRoadTrap.code,'NOT_BUILDABLE');
  assert.equal(b.task.id,'road-trap');
  const clash=tdPlayerCommand(w,b,{type:'build-tower',kind:'trap',cell:{...road}},'road-clash',f.config);
  assert.equal(clash.ok,false);assert.equal(clash.code,'RESERVED_CELL','a second order for the same road cell is refused');
  for(const kind of ['machinegun','ballista','beacon']){const r=tdPlayerCommand(w,b,{type:'build-tower',kind,cell:{...route.cells[2]}},'road-'+kind,f.config);assert.equal(r.ok,false,kind);assert.equal(r.code,'ROAD_CELL',kind+' stays off the road');}
  for(const [label,cell,code] of [['entrance',route.spawn,'SPAWN_CELL'],['exit',route.finish,'FINISH_CELL']]){const r=tdPlayerCommand(w,b,{type:'build-tower',kind:'spikes',cell:{...cell}},'road-'+label,f.config);assert.equal(r.ok,false,label);assert.equal(r.code,code,label);}
 }finally{await f.close?.();}
});

test('the browser offers only spikes and a trap on a road cell, every other tower beside it, and the mass builder follows the same rule',async()=>{
 const {towerChoices,massCellOk}=await moduleAt('web/play-actions.ts');
 const f=await tdHarness({players:1,enemies:1});
 try{
  const map=structuredClone(f.baseline.map),route=map.routes[0],road=route.cells[Math.floor(route.cells.length/2)],free=map.buildable[0];
  const rich={resources:{coins:9999,ore:999,medkits:0},skills:{shooting:0,endurance:0,medicine:0,construction:20}};
  const s={map,towers:[],forts:[],walls:[],catalogs:{towers:f.config.catalogs.towers}};
  assert.deepEqual(towerChoices(s,rich,road).map(a=>a.key),['tower:spikes','tower:trap']);
  assert.deepEqual(towerChoices(s,rich,free).map(a=>a.key),f.config.catalogs.towers.filter(t=>t.kind!=='spikes'&&t.kind!=='trap').map(t=>'tower:'+t.kind));
  assert.equal(massCellOk(s,'build-tower',free,'spikes'),false);assert.equal(massCellOk(s,'build-tower',free,'trap'),false);
  assert.equal(massCellOk(s,'build-tower',road,'spikes'),true);assert.equal(massCellOk(s,'build-tower',road,'trap'),true);
  assert.equal(massCellOk(s,'build-tower',road,'machinegun'),false);assert.equal(massCellOk(s,'build-tower',route.spawn,'spikes'),false);
  assert.equal(massCellOk(s,'build-tower',free,'machinegun'),true);assert.equal(massCellOk(s,'build-tower',road),false,'without a kind only building cells count');
  s.towers=[{cell:{...road}}];assert.equal(massCellOk(s,'build-tower',road,'spikes'),false,'an occupied road cell is not offered');
 }finally{await f.close?.();}
});
