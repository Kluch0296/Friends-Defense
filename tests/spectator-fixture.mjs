import {readFileSync} from 'node:fs';
import {frameWorld} from './frame-world.mjs';
import {moduleAt} from './helpers.mjs';
export const cellCentre=c=>({x:c.x+.5,y:c.y+.5});
const ITEM={id:'item_bag_1',ownerId:'p_off',ownerName:'Максим',catalogId:'fixture_kit',name:'Походный набор',category:'gear',condition:80,equipped:false,usable:false,starter:false};
const BAG={id:'bag_1',ownerId:'p_off',ownerName:'Максим',cell:{x:22,y:16},battleId:'battle_1',items:[ITEM],pickupAvailable:false};
const FORT_B={id:'fort_b',mapId:'',cell:{x:16,y:19},hp:120,maxHp:200,ownerId:'p_hero',kind:'barricade',level:1,damage:null,rangeCells:null,intervalGameMs:null};
const player=(id,name,role,deployed,position,extra={})=>({id,name,level:1,xp:0,skills:{shooting:0,endurance:0,medicine:0},hp:100,maxHp:100,role,resources:{coins:160,ore:4,medkits:1},joined:true,deployed,manualPassive:false,lastEngagementWallMs:1000000,position,anchor:{x:12,y:13},defenseAnchor:{x:12,y:13},motionEpoch:0,task:null,...extra});
export async function spectatorFixtures(){
 const {project}=await moduleAt('src/application/projection.ts');
 const {generateCamp,generateTDMap}=await moduleAt('src/domain/map.ts');
 const {loadGameConfig}=await moduleAt('src/domain/config.ts');
 const {isPublicSnapshot}=await moduleAt('src/shared/validation.ts');
 const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
 const manifest=JSON.parse(readFileSync('public/art/asset-manifest.json','utf8'));
 const homeMap=generateCamp('home_fixture',config);
 const world=(map,players)=>{const w=frameWorld({stateVersion:1,gameMs:0,lastObservedWallMs:1000000,speed:1,testMode:true,runId:'run',waveId:'wave',phaseId:'phase',map:homeMap,items:[],starterGrants:[],players},config);if(map!==homeMap){w.map=map;for(const p of w.players)if(p.deployed)p.deployedMapId=map.id;}return w;};
 const home=project(world(homeMap,[
  player('p_hero','Ира','defense',true,{x:12.5,y:13.5}),
  player('p_medic','Лена','medic',true,{x:14.5,y:13.5},{manualPassive:true}),
  player('p_wounded','Саша','attack',true,{x:16.5,y:14.5}),
  player('p_off','Максим','defense',false,null),
  player('p_hosp','Антон','defense',true,{x:10.5,y:15.5}),
 ]),config,'fixture',1,1000000,[]);
 const wounded=home.players.find(p=>p.id==='p_wounded');wounded.lifeState='wounded';wounded.hp=0;wounded.bleedRemainingGameMs=30000;
 const hospitalized=home.players.find(p=>p.id==='p_hosp');hospitalized.lifeState='hospitalized';hospitalized.hospitalRemainingWallMs=500000;
 home.run.phase='preparation';
 home.forts=[{...FORT_B,mapId:homeMap.id},{id:'fort_s',mapId:homeMap.id,cell:{x:20,y:19},hp:50,maxHp:200,ownerId:'p_medic',kind:'sentry',level:2,damage:8,rangeCells:4,intervalGameMs:500}];
 home.bags=[BAG];
 if(!isPublicSnapshot(home))throw new Error('FIXTURE_INVALID');

 const tdMap=generateTDMap('fixture-seed',config);
 const route=tdMap.routes[0],cells=[...route.cells].reverse(); // fixture positions were laid out along the old left-to-right order
 const heroPosition={x:cells[5].x+.5,y:cells[5].y-1+.5};
 const td=project(world(tdMap,[
  player('p_hero','Ира','defense',true,heroPosition),
  player('p_medic','Лена','medic',false,null,{manualPassive:true}),
  player('p_wounded','Саша','attack',false,null),
  player('p_off','Максим','defense',false,null),
  player('p_hosp','Антон','defense',false,null),
 ]),config,'fixture',2,1002000,[]);
 td.run.phase='td-assault';td.run.phaseId='phase_td';td.run.phaseRemainingGameMs=null;
 for(const wall of td.walls)wall.mapId=homeMap.id;td.core.mapId=homeMap.id;
 const towerCells=[],used=new Set();
 for(const c of tdMap.buildable){const k=c.x+','+c.y;if(used.has(k))continue;used.add(k);towerCells.push(c);if(towerCells.length===5)break;}
 if(towerCells.length!==5)throw new Error('FIXTURE_HAS_TOO_FEW_BUILD_CELLS');
 td.towers=[['frost',1],['fire',2],['machinegun',3],['spikes',1],['trap',1]].map(([kind,level],i)=>({id:'tower_'+kind,ownerId:'p_hero',kind,cell:towerCells[i],level,range:3,damage:5,intervalGameMs:1000,constructionRemainingGameMs:kind==='trap'?5000:null,upgradeRemainingGameMs:null,effects:[],nextUpgrade:null}));
 td.enemies=[['runner',10],['fighter',13],['brute',16],['frost-resistant',19]].map(([kind,index])=>({id:'enemy_'+kind,kind,position:cellCentre(cells[index]),hp:30,maxHp:40,routeId:route.id,damage:5,speedCellsPerGameSecond:1,attackIntervalGameMs:1000,attackRangeCells:1,resistances:kind==='frost-resistant'?[{kind:'frost-slow',reductionRatio:.5}]:[],routeProgress:.3,targetId:null,effects:kind==='runner'?[{kind:'slow',magnitude:.3,remainingGameMs:900}]:kind==='brute'?[{kind:'burn',magnitude:2,remainingGameMs:900}]:[]}));
 td.forts=[{...FORT_B,id:'fort_off',mapId:'home_fixture'}];
 td.bags=[{...BAG,id:'bag_td',cell:{x:cells[5].x+2,y:cells[5].y-1}}];
 if(!isPublicSnapshot(td))throw new Error('FIXTURE_INVALID');
 return {config,manifest,home,td};
}
