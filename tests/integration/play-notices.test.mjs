import test from 'node:test';
import assert from 'node:assert/strict';
import {moduleAt} from '../helpers.mjs';
const {createPlayNotices}=await moduleAt('src/adapters/play-notices.ts');

// A fake engine: the test emits notices and counts the listeners the notices module keeps.
function fakeEngine(){const listeners=new Set();return {listeners,subscribeTaskNotices(listener){listeners.add(listener);return ()=>{listeners.delete(listener);};},emit(playerId,taskId,message){for(const l of listeners)l({playerId,taskId,message});}};}

test('priming returns the cursor with no notices and does not replay old ones',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 e.emit('p1','t1','first');e.emit('p1','t2','second');
 assert.deepEqual(n.list('p1',null),{cursor:2,notices:[]});
 assert.deepEqual(n.list('p1',0),{cursor:2,notices:[{id:1,taskId:'t1',message:'first'},{id:2,taskId:'t2',message:'second'}]});
 n.close();
});

test('a poll returns only the newer notices of its own player, oldest first',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 const {cursor}=n.list('p1',null);
 e.emit('p1','t1','one');e.emit('p2','t9','other');e.emit('p1','t2','two');
 const first=n.list('p1',cursor);
 assert.equal(first.cursor,3);assert.deepEqual(first.notices.map(x=>x.message),['one','two']);
 assert.deepEqual(n.list('p1',first.cursor).notices,[]);
 assert.deepEqual(n.list('p2',cursor).notices.map(x=>x.message),['other']);
 n.close();
});

test('each player keeps at most the newest perPlayer notices',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 for(let i=1;i<=25;i++)e.emit('p1','t'+i,'m'+i);
 const {notices,cursor}=n.list('p1',0);
 assert.equal(cursor,25);assert.equal(notices.length,20);assert.equal(notices[0].message,'m6');assert.equal(notices[19].message,'m25');
 n.close();
});

test('an after cursor ahead of the counter (server restart) replays from zero',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 e.emit('p1','t1','a');e.emit('p1','t2','b');
 assert.deepEqual(n.list('p1',500).notices.map(x=>x.message),['a','b']);
 n.close();
});

test('a null player gets an empty answer with the cursor',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 e.emit('p1','t1','a');
 assert.deepEqual(n.list(null,0),{cursor:1,notices:[]});
 assert.deepEqual(n.list(null,null),{cursor:1,notices:[]});
 n.close();
});

test('close unsubscribes and clears the buffer',()=>{
 const e=fakeEngine();const n=createPlayNotices(e);
 e.emit('p1','t1','a');assert.equal(e.listeners.size,1);
 n.close();
 assert.equal(e.listeners.size,0);
 e.emit('p1','t2','b');
 assert.deepEqual(n.list('p1',0),{cursor:1,notices:[]});
});

test('without subscribeTaskNotices every answer is empty',()=>{
 const n=createPlayNotices({});
 assert.deepEqual(n.list('p1',null),{cursor:0,notices:[]});
 assert.deepEqual(n.list('p1',0),{cursor:0,notices:[]});
 n.close();
});

test('the player cap evicts the least recently updated player',()=>{
 const e=fakeEngine();const n=createPlayNotices(e,{players:2});
 e.emit('a','t','a1');e.emit('b','t','b1');
 e.emit('a','t','a2');
 e.emit('c','t','c1');
 assert.deepEqual(n.list('b',0).notices,[],'b was the least recently updated and is gone');
 assert.deepEqual(n.list('a',0).notices.map(x=>x.message),['a1','a2']);
 assert.deepEqual(n.list('c',0).notices.map(x=>x.message),['c1']);
 n.close();
});
