import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fixture} from './helpers.mjs';

// Values are deliberately declared independently of the contract. The compiler guard below
// makes additions to either a discriminant or a finite selector fail until accountable.
const specs = {
 'admin-time': {paused:[true,false],speed:[1,2,5]},
 'admin-test-mode': {enabled:[true,false]},
 'admin-phase': {action:['preparation','td','hero','finish','next-wave']},
 'admin-run': {action:['restart','win','lose']},
 'admin-player-teleport': {}, 'admin-player-stats': {}, 'admin-player-resources': {},
 'admin-player-heal': {}, 'admin-player-revive': {},
 'admin-player-role': {role:['defense','attack','medic']},
 'admin-player-activity': {mode:['active','auto-passive','manual-passive']},
 'admin-player-wound': {}, 'admin-player-hospital': {}, 'admin-player-discharge': {},
 'admin-hospital-duration': {applyToCurrent:[true,false]},
 'admin-enemy-spawn': {kind:['runner','fighter','brute','frost-resistant']},
 'admin-enemy-remove': {},
 'admin-test-attack': {scenario:['wall','core','player'],kind:['runner','fighter','brute','frost-resistant']},
 'admin-map-regenerate': {},
 'admin-tower-create': {kind:['frost','fire','machinegun','spikes','trap','watchtower','ballista','mortar','arc','beacon'],bypassCost:[true,false]},
 'admin-tower-remove': {}, 'admin-tower-level': {bypassCost:[true,false]},
 'admin-hull-health': {target:['wall','core']},
 'admin-fort-create': {kind:['barricade','sentry'],bypassCost:[true,false]},
 'admin-fort-remove': {},
 'admin-difficulty': {scope:['next-wave','test-current']},
 'admin-bag-create': {}, 'admin-bag-move': {}, 'admin-item-return': {}, 'admin-test-redrop': {},
 'admin-scenario': {scenario:['solo-defense','ten-players','revive','gear-rescue','defeat']},
};
// Exercise each finite value, varying one selector at a time; this is not a claim
// of a Cartesian proof of all combinations (deep gameplay suites complement it).
export const operationManifest = Object.entries(specs).flatMap(([type,fields])=>{
 const base=Object.fromEntries(Object.entries(fields).map(([key,values])=>[key,values[0]]));
 const variants=[{...base}];
 for(const [key,values] of Object.entries(fields))for(const value of values.slice(1))variants.push({...base,[key]:value});
 return variants.map((variant,index)=>({id:type+':'+index,type,variant}));
});

export function assertOperationCompleteness(source=readFileSync('src/shared/contracts.ts','utf8'),rows=operationManifest){
 const dir=fixture(),file=join(dir,'admin-completeness.ts');
 const guard=`
const coveredRows = ${JSON.stringify(rows.map(row=>({type:row.type,...row.variant})))} as const;
type Covered = typeof coveredRows[number];
// Enemy kinds (34) are an open catalogue checked by the bestiary tests; only their selector is exempt from the finite-value proof.
type Finite<V> = string extends V ? never : number extends V ? never : V extends EnemyKind ? never : V extends string|number|boolean ? V : never;
type MissingFor<O extends AdminOperation> = { [K in keyof O]-?: Exclude<Finite<NonNullable<O[K]>>, K extends keyof Extract<Covered,{type:O['type']}> ? Extract<Covered,{type:O['type']}>[K] : never> }[keyof O];
type MissingValues<O = AdminOperation> = O extends AdminOperation ? MissingFor<O> : never;
const allOperationsCovered: Exclude<AdminOperation['type'],Covered['type']> extends never ? true : false = true;
const allFiniteValuesCovered: [MissingValues] extends [never] ? true : false = true;
const noUnknownOperations: Exclude<Covered['type'],AdminOperation['type']> extends never ? true : false = true;
`;
 writeFileSync(join(dir,'enemies.ts'),readFileSync('src/shared/enemies.ts','utf8'));
 writeFileSync(file,source+'\n'+guard);
 try{execFileSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--noEmit','--strict','--skipLibCheck','--target','es2022','--module','esnext','--moduleResolution','bundler','--types','node',file],{encoding:'utf8',windowsHide:true,stdio:'pipe'});}
 catch(error){assert.fail('Missing operation or finite selector coverage: '+String(error.stdout??error.message));}
 return {operations:new Set(rows.map(row=>row.type)).size,variants:rows.length};
}

const read=(id,source,request,evidence)=>({id,source,request,evidence,browser:{status:'pending',observations:[],screenshots:[]}});
export const readManifest=[
 read('shared-map','source16','Общая карта и визуализация','HTTP / and /admin share exact index/static bundle; browser supervisor'),
 read('select-player','source16.3','Выбор героя и его положение','HTTP snapshot players; browser map inspector/teleport'),
 read('enemy-inspector','source16.4','Характеристики противника','HTTP snapshot enemies; browser enemy inspector'),
 read('td-seed','source16.5','Просмотр seed','HTTP snapshot map.seed; browser map readout'),
 read('td-routes','source16.5','Просмотр маршрутов','HTTP snapshot map.routes; browser shared routes'),
 read('td-buildable','source16.5','Разрешённые клетки строительства','HTTP snapshot map.buildable; browser buildable layer'),
 ...['wave','active','passive','budget','coefficients','composition'].map(key=>read('difficulty-'+key,'source16.6',key,'HTTP snapshot run/difficulty; browser difficulty readout')),
 read('health','hospital10','Здоровье персонажа','HTTP snapshot players.hp/maxHp; browser player readout'),
 read('hospital-timer','hospital10','Госпитальный таймер','HTTP snapshot players.hospitalRemainingWallMs; browser player inspector'),
 read('bag-contents','v0.4admin','Содержимое тестовых сумок','HTTP snapshot bags.items; browser bag inspector'),
 read('item-custody','v0.4admin','Цепочка владения предметом','HTTP protected /api/admin/custody/:id; browser custody readout'),
];

export const sourceOperationRequests={
 source16:['admin-time','admin-phase','admin-run','admin-player-teleport','admin-player-stats','admin-player-resources','admin-player-heal','admin-player-revive','admin-player-role','admin-player-activity','admin-enemy-spawn','admin-enemy-remove','admin-test-attack','admin-map-regenerate','admin-tower-create','admin-tower-remove','admin-tower-level','admin-hull-health','admin-fort-create','admin-fort-remove','admin-scenario','admin-difficulty','admin-test-mode'],
 hospital10:['admin-player-wound','admin-player-revive','admin-player-hospital','admin-player-discharge','admin-hospital-duration'],
 'v0.4admin':['admin-bag-create','admin-bag-move','admin-item-return','admin-test-redrop'],
};
