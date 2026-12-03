import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';
const {placeLabels,stackOffsets,rulerLabels,shortLabels,overlaps}=await moduleAt('web/layout.ts');
const bounds={x:30,y:30,w:870,h:620};
const req=(key,cx,cy,w=80,h=18)=>({key,x:cx-w/2,w,h,candidates:[cy,cy+h+1,cy-40,cy-40-h-1]});

test('V-1: neighbouring labels never overlap; the next free row is taken, then the label hides as “+N” on its blocker',()=>{
 const placed=placeLabels([req('a',300,300),req('b',310,300),req('c',305,300),req('d',300,300),req('e',300,300)],bounds);
 for(const [i,a] of placed.entries())for(const b of placed.slice(i+1))assert.equal(overlaps(a,b),false,a.key+' overlaps '+b.key);
 assert.deepEqual(placed.map(p=>p.key),['a','b','c','d']);
 assert.deepEqual(placed.map(p=>p.y),[300,319,260,241],'below, further below, above, further above');
 assert.equal(placed.find(p=>p.key==='a').hidden,1,'the fifth label is counted on the label that blocked its first row');
});
test('V-1: obstacles (wound plates) are respected and a free label keeps its preferred row',()=>{
 const placed=placeLabels([req('a',300,300),req('far',600,300)],bounds,[{x:250,y:295,w:100,h:30}]);
 assert.equal(placed.find(p=>p.key==='a').y,260,'the label avoids the plate');assert.equal(placed.find(p=>p.key==='far').y,300);
});
test('V-9: a label at the bottom or side edge is pressed into the visible map instead of being cut',()=>{
 const [bottom]=placeLabels([req('b',400,645)],bounds);assert.equal(bottom.y+bottom.h,650);
 const [left]=placeLabels([req('l',20,300)],bounds);assert.equal(left.x,30);
});
test('V-2: actors sharing a cell get distinct stable offsets inside the cell and one stack with the count',()=>{
 const items=[{id:'b',x:4.5,y:4.5},{id:'a',x:4.6,y:4.4},{id:'c',x:4.2,y:4.8},{id:'solo',x:9.5,y:9.5}];
 const {offsets,stacks}=stackOffsets(items,.22);
 assert.deepEqual(stacks,[{cellX:4,cellY:4,count:3}]);assert.deepEqual(offsets.get('solo'),{dx:0,dy:0});
 const spots=['a','b','c'].map(id=>offsets.get(id));for(const o of spots)assert.ok(Math.abs(Math.hypot(o.dx,o.dy)-.22)<1e-9);
 assert.equal(new Set(spots.map(o=>o.dx.toFixed(6)+o.dy.toFixed(6))).size,3);
 assert.deepEqual(stackOffsets([...items].reverse(),.22).offsets.get('a'),offsets.get('a'),'order of arrival does not move an actor');
});
test('V-5: column labels are spaced by their real width; АА/АБ/АВ never touch and the selected column is reserved',()=>{
 const width=i=>i<33?8:16,center=i=>i*15;const all=Array.from({length:40},(_,i)=>i);
 const shown=rulerLabels(all,center,width,4);
 for(const [k,i] of shown.entries()){const j=shown[k+1];if(j===undefined)break;assert.ok(center(j)-width(j)/2>=center(i)+width(i)/2+4,i+'/'+j);}
 assert.ok(shown.includes(1)&&shown.includes(2),'single letters fit every column at 15 px');assert.ok(!(shown.includes(34)&&shown.includes(35)),'two-letter labels skip a column');
 const kept=rulerLabels(all,center,width,4,35);assert.ok(!kept.includes(35)&&!kept.includes(34)&&!kept.includes(36),'neighbours of the selected column give way');
});
test('V-8: equal cut nicknames keep a distinguishing tail; short and unique names stay as they are',()=>{
 const m=shortLabels(['Тестовый герой 01','Тестовый герой 02','Ира','Очень длинное имя игрока']);
 assert.equal(m.get('Ира'),'Ира');assert.equal(m.get('Очень длинное имя игрока'),'Очень длинное …');
 assert.equal(m.get('Тестовый герой 01'),'Тестовый гер…01');assert.equal(m.get('Тестовый герой 02'),'Тестовый гер…02');
 for(const v of m.values())assert.ok([...v].length<=15);
});
