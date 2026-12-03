import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const [modulePath,file,configPath,mode,speedText]=process.argv.slice(2),speed=Number(speedText);
const {createEngine,SQLiteStore,loadGameConfig}=await import(pathToFileURL(modulePath).href),config=loadGameConfig(JSON.parse(readFileSync(configPath,'utf8'))),store=new SQLiteStore(file);let wall=1000000,mono=0,observed=0;
const clock={wallNow:()=>wall,monotonicNow:()=>mono};let armed=false;
const port=new Proxy(store,{get(target,key){if(key==='commit')return batch=>{if(armed&&batch.receiptInserts.some(r=>r.commandId==='sim:crash-join')&&mode==='before-ack'){process.stdout.write(JSON.stringify({mode,speed,observedGameMs:observed,saved:target.saved().gameMs})+'\n');process.exit(0);}return target.commit(batch);};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
const engine=await createEngine({store:port,config,clock,testMode:true,domains:{combat(w){observed=w.gameMs;return false;}}});armed=true;
const ctx={kind:'simulator',actorId:'sim:crash',commandId:'sim:crash-join',receivedWallMs:wall};
const receipt=await engine.dispatch(ctx,{type:'join',displayName:'Ира'});wall+=300;await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:crash-speed',receivedWallMs:wall},{type:'admin-time',speed});
// after-ack: the replies went out and nothing was saved since the start. after-save: the accepted state is saved (8.3a save point),
// then a move and fixed steps run that no save point covers before the crash.
if(mode==='after-save'){store.save('stage');const p=engine.publicSnapshot().players[0];wall+=300;await engine.dispatch({...ctx,commandId:'sim:crash-move',receivedWallMs:wall},{type:'move',cell:{x:Math.floor(p.position.x)+10,y:Math.floor(p.position.y)}});await engine.advance(wall,mono);const steps={1:37,2:27,5:17}[speed];for(let i=0;i<steps;i++){wall+=50;mono+=50;await engine.advance(wall,mono);}}
process.stdout.write(JSON.stringify({mode,speed,receipt,observedGameMs:observed,saved:store.saved().gameMs,items:store.load().checkpoint.world.items.length})+'\n');
process.exit(0);
