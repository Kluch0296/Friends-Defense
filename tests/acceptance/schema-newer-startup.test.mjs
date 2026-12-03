import test from 'node:test';import assert from 'node:assert/strict';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {moduleAt,fixture,environment,waitFor} from '../helpers.mjs';
import {port,launch,send,ready,crash} from './production-harness.mjs';
const {acquireProcessLock}=await moduleAt('src/infrastructure/process-lock.ts');

// Full durable image: every table's rows, sqlite_schema and user_version.
function image(file){const db=new DatabaseSync(file,{readOnly:true});try{const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>r.name);return {tables:Object.fromEntries(tables.map(table=>[table,db.prepare('SELECT * FROM "'+table+'" ORDER BY rowid').all()])),schema:db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),version:db.prepare('PRAGMA user_version').get()};}finally{db.close();}}
function setUserVersion(file,version){const db=new DatabaseSync(file);try{db.exec('PRAGMA user_version='+version);}finally{db.close();}}
async function startupRefusal(file){const instance=launch(file);await waitFor(()=>instance.child.exitCode!==null||instance.child.signalCode!==null,45000);return instance;}

test('newer schema on dist exits with SCHEMA_NEWER and leaves the world and owner lock intact',{timeout:180000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;
 const first=launch(file);try{await ready(first,url);await send(dir,{receipt:'schema-newer-join'});}finally{await crash(first);}
 const dbFile=join(dir,'world.sqlite');setUserVersion(dbFile,6);const before=image(dbFile);
 const refused=await startupRefusal(file);
 assert.equal(refused.child.exitCode,1);assert.equal(refused.child.signalCode,null);
 assert.match(refused.log(),/Запуск остановлен: SCHEMA_NEWER\. Сохранённый мир не заменён\./);
 assert.match(refused.log(),/Схема базы новее этой сборки \(поддерживается до 5\)/);
 assert.doesNotMatch(refused.log(),/STORAGE_INVALID/);
 assert.deepEqual(image(dbFile),before);
 const release=acquireProcessLock(dir);release();
});

test('corrupt world JSON on dist still reports STORAGE_INVALID and never SCHEMA_NEWER',{timeout:180000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;
 const first=launch(file);try{await ready(first,url);await send(dir,{receipt:'schema-control-join'});}finally{await crash(first);}
 const dbFile=join(dir,'world.sqlite');const db=new DatabaseSync(dbFile);try{db.prepare('UPDATE world SET json=?').run('{}');}finally{db.close();}
 const refused=await startupRefusal(file);
 assert.equal(refused.child.exitCode,1);
 assert.match(refused.log(),/Запуск остановлен: STORAGE_INVALID\./);
 assert.doesNotMatch(refused.log(),/SCHEMA_NEWER/);
});
