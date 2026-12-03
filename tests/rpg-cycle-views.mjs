// Ticket 9.9: the same hero's run and legacy seen three ways — the public snapshot, the Discord replies of !таланты and !летопись,
// and the hero window of the web client — reduced to one shape so a test can assert they agree.
// Shape: {free, earned, respecCost, taken:[talent names, sorted], chronicle:['name|tier' or 'name|tier|progress/target', sorted], title}.
// The chronicle lists every group except hidden unearned ones; a tier is 'full' when every tier of the group is earned, otherwise
// the number of earned tiers (0 included), and a counted group adds its counter progress.
import {webHarness,mockSockets} from './acceptance/web-harness.mjs';

const sorted=list=>[...list].sort();

/** The view of one hero in a public snapshot (the projection every client receives). */
export function snapshotView(snapshot,playerId){
 const p=snapshot.players.find(x=>x.id===playerId);if(!p)throw new Error('SNAPSHOT_PLAYER_MISSING '+playerId);
 const names=new Map(snapshot.catalogs.talents.map(t=>[t.id,t.name]));
 return {
  free:p.talents.points,earned:p.talents.earned,respecCost:p.talents.respecCost,
  taken:sorted(p.talents.taken.map(id=>names.get(id)??id)),
  chronicle:sorted(p.chronicle.entries.filter(e=>!(e.hidden&&e.tier===0)).map(e=>e.name+'|'+(e.tier===e.tiers?'full':e.tier)+(e.progress!==null&&e.target!==null?'|'+e.progress+'/'+e.target:''))),
  title:p.title??null,
 };
}

/** The view a Discord player reads: the pages of !таланты and of !летопись exactly as the bot sends them. */
export function discordView(talentPages,chroniclePages){
 const talents=talentPages.join('\n'),chronicle=chroniclePages.join('\n');
 const head=/Таланты: свободно ◆ (\d+) из (\d+) · пересборка: (?:бесплатно|(\d+) монет)\./u.exec(talents);
 if(!head)throw new Error('DISCORD_TALENTS_HEADER '+talents.slice(0,200));
 const taken=talents.split('\n').map(line=>line.split(' · ')).filter(parts=>parts.length>=5&&parts[0]!=='Мастерство'&&parts.at(-1)==='взят').map(parts=>parts[1]);
 const top=/Летопись: ачивок (\d+) · титул: (?:нет|«([^»]+)»)\./u.exec(chronicle);
 if(!top)throw new Error('DISCORD_CHRONICLE_HEADER '+chronicle.slice(0,200));
 const earned=[];
 for(const parts of chronicle.split('\n').map(line=>line.split(' · ')).filter(parts=>parts.length>=2&&parts[0]!=='???')){
  const level=/^уровень (\d+) из (\d+)$/u.exec(parts[1]),progress=/^\d+\/\d+$/u.test(parts[2]??'')?'|'+parts[2]:'';
  if(parts[1]==='получена')earned.push(parts[0]+'|full'+progress);
  else if(parts[1]==='не получена')earned.push(parts[0]+'|0'+progress);
  else if(level)earned.push(parts[0]+'|'+(level[1]===level[2]?'full':level[1])+progress);
 }
 return {free:Number(head[1]),earned:Number(head[2]),respecCost:Number(head[3]??0),taken:sorted(taken),chronicle:sorted(earned),title:top[2]??null,achievements:Number(top[1])};
}

const all=(root,predicate)=>{const out=[];const walk=n=>{if(predicate(n))out.push(n);for(const c of n.children??[])walk(c);};walk(root);return out;};

/**
 * The hero window a signed-in player sees: the given web entry runs in the Node DOM harness with a play session for playerId, receives
 * the snapshot as its stream frame, and the Таланты and Летопись tabs are opened from the inventory button menu.
 */
export async function heroWindowView({source,html,manifest,snapshot,playerId}){
 const {Socket,sockets}=mockSockets();
 const session={enabled:true,authenticated:true,discordId:'1',name:'Игрок',playerId,csrfToken:'csrf-rpg-cycle',expiresAt:Date.now()+86400000};
 const reply=value=>({ok:true,status:200,json:async()=>structuredClone(value)});
 const fetch=async url=>{
  if(url==='/api/play/session')return reply(session);
  if(url.startsWith('/api/play/notices'))return reply({ok:true,cursor:0,notices:[]});
  if(url==='/api/snapshot')return new Promise(()=>{});
  return reply(manifest);
 };
 const h=webHarness(source,{fetch,WebSocket:Socket,manifest,html});
 await h.flush();sockets[0].open();sockets[0].frame(snapshot);await h.flush();
 h.elements.get('inventory-toggle').emit('click');h.elements.get('hero-menu-talents').emit('click');await h.flush();
 const talents=h.elements.get('hero-talents');
 const pointsText=all(talents,n=>/^◆ \d+ свободно · заработано \d+$/u.test(n.ownText??''))[0]?.ownText;
 const points=/^◆ (\d+) свободно · заработано (\d+)$/u.exec(pointsText??'');
 if(!points)throw new Error('WINDOW_POINTS_MISSING');
 const respecButton=all(talents,n=>n.tagName==='BUTTON'&&/^Пересобрать · /u.test(n.ownText??''))[0];
 const respec=/^Пересобрать · (?:бесплатно|(\d+) монет)$/u.exec(respecButton?.ownText??'');
 if(!respec)throw new Error('WINDOW_RESPEC_MISSING');
 const taken=all(talents,n=>n.classList?.contains('talent-card')&&n.classList.contains('is-taken')&&all(n,x=>x.classList?.contains('talent-state')&&x.ownText==='Взят').length>0)
  .map(card=>all(card,x=>x.classList?.contains('talent-name'))[0].ownText);
 h.elements.get('hero-tab-chronicle').emit('click');await h.flush();
 const chronicle=h.elements.get('hero-chronicle');
 const earned=all(chronicle,n=>n.classList?.contains('chronicle-entry')).map(item=>{
  const name=all(item,x=>x.classList?.contains('chronicle-name'))[0].ownText,tier=all(item,x=>x.classList?.contains('chronicle-tier'))[0]?.ownText;
  const level=tier?/^уровень (\d+) из (\d+)$/u.exec(tier):null,progress=all(item,x=>x.classList?.contains('chronicle-progress'))[0]?.ownText;
  return name==='???'?null:name+'|'+(!item.classList.contains('is-earned')?'0':!level||level[1]===level[2]?'full':level[1])+(progress?'|'+progress:'');
 }).filter(x=>x!==null);
 const select=all(chronicle,n=>n.tagName==='SELECT')[0];
 return {free:Number(points[1]),earned:Number(points[2]),respecCost:Number(respec[1]??0),taken:sorted(taken),chronicle:sorted(earned),title:select?.value?select.value:null};
}
