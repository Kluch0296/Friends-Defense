import {performance} from 'node:perf_hooks';
import {observeDelivery} from './discord-delivery.js';
import type {DeliveryLogger,DeliverySurface,DeliveryOutcome} from './discord-delivery.js';
import {Client,GatewayIntentBits,Partials,ChannelType,Events,HTTPError} from 'discord.js';
import type {Message,ChatInputCommandInteraction,ApplicationCommandDataResolvable,REST} from 'discord.js';
import type {GameEngine} from '../application/engine.js';
import type {CommandResult,PlayerCommand} from '../shared/contracts.js';
import {SPEECH_MAX_CHARS} from '../shared/contracts.js';
import {updateDiscordStatus} from '../application/discord-lifecycle.js';
import {safeReplyText,REPLY_MAX_UNITS,REPLY_MAX_BYTES,REPLY_MAX_PAGES} from '../application/russian-presentation.js';
import {parseRussianCommand} from './command-parser.js';
import {parseDiscordSlash,registerDiscordSlash,slashDefinitions} from './discord-slash.js';
import {discordId} from './discord-access.js';
import {heroName} from './hero-name.js';
import type {DiscordAccess} from './discord-access.js';
import {ownDiscordTransport} from './discord-transport.js';
export interface DiscordClientPort {
 on(event:string,listener:(...args:any[])=>void):unknown;
 off(event:string,listener:(...args:any[])=>void):unknown;
 login(token:string):Promise<unknown>;
 destroy():void|Promise<void>;
 rest?:REST;
 application?:{commands:{create(command:ApplicationCommandDataResolvable):Promise<unknown>;fetch(...args:any[]):Promise<any>}}|null;ws?:object;
}
export type SlashRegistrationStatus='disabled'|'pending'|'registering'|'ready'|'failed';
export interface DiscordAdapter {handleMessage(message:Message):Promise<void>;handleInteraction(interaction:ChatInputCommandInteraction):Promise<void>;slashRegistrationStatus():SlashRegistrationStatus;close():Promise<void>}
export function discordClientOptions():{intents:number[];partials:Partials[]} {return {intents:[GatewayIntentBits.DirectMessages],partials:[Partials.Channel]};}
// A local malformed-input screen, never a claim that a token is valid.
export function locallyPlausibleToken(token:string):boolean {return token.includes('.')&&!/[\s\u0000-\u001f\u007f]/u.test(token);}
function transientLoginError(error:unknown):boolean {if(error instanceof HTTPError)return error.status>=500;if(!error||typeof error!=='object')return false;const e=error as {name?:unknown;message?:unknown;code?:unknown;cause?:unknown};const cause=e.cause as {code?:unknown}|null|undefined;if(e.name==='AbortError'||e.name==='TimeoutError'||e.message==='fetch failed')return true;const code=e.code??cause?.code;return typeof code==='string'&&['ENOTFOUND','EAI_AGAIN','ECONNRESET','ECONNREFUSED','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(code);}
type DeliveryPlan={pages:string[];limited:boolean};
// Authored receipts remain exact; this private delivery plan observes safe limits.
function replyPages(text:string|string[]):DeliveryPlan {
 const inputs=(typeof text==='string'?[text]:text).map(safeReplyText).filter(input=>input.trim());
 const pages:string[]=[];let bytes=0;
 for(let index=0;index<inputs.length;index++){
  const input=inputs[index]!;let page='';
  const append=()=>{if(!page.trim()){page='';return true;}if(pages.length>=REPLY_MAX_PAGES)return false;pages.push(page);page='';return true;};
  for(const point of input){
   if(page.length+point.length>REPLY_MAX_UNITS&&!append())return {pages,limited:true};
   const size=Buffer.byteLength(point,'utf8');if(bytes+size>REPLY_MAX_BYTES||pages.length>=REPLY_MAX_PAGES){append();return {pages,limited:true};}
   page+=point;bytes+=size;
  }
  if(!append())return {pages,limited:true};
 }
 return {pages,limited:false};
}
const resultPages=(result:CommandResult):DeliveryPlan=>{const retained=replyPages(result.data?.textPages??[]);if(retained.pages.length)return retained;const fallback=replyPages(result.message);return fallback.pages.length?fallback:{pages:['Подробности ответа недоступны. !статус — текущее состояние.'],limited:retained.limited||fallback.limited};};
const accessRefusal='Доступ к игре пока не открыт. Попросите организатора добавить вас в список участников.';
const busyRefusal='Очередь занята. Повторите команду позже.';
const controlTypes=new Set(['help','status','inventory','shop','cancel','leave']);
export function startDiscord(engine:GameEngine,{token,access,clock=()=>Date.now(),clientFactory,replyTimeoutMs=5000,registrationTimeoutMs=replyTimeoutMs,registerSlash=false,onRegistrationStatus,onDelivery,monotonicNow=()=>performance.now(),loginRetryDelaysMs=[5000,10000,20000,40000,60000],onRegistrationWrites}:{token:string;access:DiscordAccess;clock?:()=>number;clientFactory?:()=>DiscordClientPort;replyTimeoutMs?:number;registrationTimeoutMs?:number;registerSlash?:boolean;onRegistrationStatus?:(status:SlashRegistrationStatus)=>void;onDelivery?:DeliveryLogger;monotonicNow?:()=>number;loginRetryDelaysMs?:number[];onRegistrationWrites?:(count:number)=>void}):DiscordAdapter {
 let closing=false,closePromise:Promise<void>|null=null,registration:Promise<void>|null=null,login:Promise<unknown>|null=null,retryIndex=0,retryTimer:ReturnType<typeof setTimeout>|undefined;
 const admitted=new Set<Promise<void>>(),denied=new Set<Promise<void>>(),overloaded=new Set<Promise<void>>();
 const authors=new Map<string,{admitted:number;denied:number;overloaded:number}>();
 let slashStatus:SlashRegistrationStatus=registerSlash&&token?'pending':'disabled';
 const registrationStatus=(status:SlashRegistrationStatus)=>{slashStatus=status;try{onRegistrationStatus?.(status);}catch{}};
 let client:DiscordClientPort|null=null;try{if(token&&locallyPlausibleToken(token))client=clientFactory?.()??new Client(discordClientOptions());}catch{}
 const transport=ownDiscordTransport(client?.rest),delivery=observeDelivery(onDelivery,monotonicNow);
 updateDiscordStatus(engine,token?'disconnected':'disabled');if(token&&!client&&registerSlash)registrationStatus('failed');
 const outcome=(error:unknown,started:number,timeout:number):DeliveryOutcome=>{
  if(closing)return 'cancelled';const code=error instanceof Error?error.message:'';
  if(code==='DISCORD_QUEUE_FULL'||code==='DISCORD_RATE_LIMITED')return 'limited';
  if(code==='DISCORD_CLOSED')return 'cancelled';
  if(code==='DISCORD_CANCELLED'||error instanceof Error&&error.name==='AbortError'||monotonicNow()-started>=timeout)return 'timeout';return 'failed';
 };
 const messageReply=async(message:Message,text:string|string[]|DeliveryPlan,dispatchReturned=false)=>{
  const plan=typeof text==='object'&&!Array.isArray(text)?text:replyPages(text);let completed=0;
  for(const content of plan.pages){const started=monotonicNow();try{await transport.run(()=>message.reply({content,allowedMentions:{parse:[],repliedUser:false},failIfNotExists:false}),replyTimeoutMs);completed++;}catch(error){delivery.record({surface:'dm',stage:'reply',outcome:outcome(error,started,replyTimeoutMs),completedPages:completed,plannedPages:plan.pages.length,dispatchReturned});return;}}
  if(plan.limited)delivery.record({surface:'dm',stage:'reply',outcome:'limited',completedPages:completed,plannedPages:plan.pages.length,dispatchReturned});
 };
 const interactionReply=async(interaction:ChatInputCommandInteraction,text:string|string[]|DeliveryPlan,acknowledged=false,dispatchReturned=false)=>{
  const plan=typeof text==='object'&&!Array.isArray(text)?text:replyPages(text);let first=true,completed=0;
  for(const content of plan.pages){const options={content,allowedMentions:{parse:[] as const,repliedUser:false}},timeout=first&&!acknowledged&&!interaction.deferred&&!interaction.replied?Math.min(2500,replyTimeoutMs):replyTimeoutMs,started=monotonicNow();try{
   await transport.run<unknown>(()=>first?(acknowledged||interaction.deferred||interaction.replied?interaction.editReply(options):interaction.reply(options)):interaction.followUp(options),timeout);first=false;completed++;
  }catch(error){delivery.record({surface:'slash',stage:'reply',outcome:outcome(error,started,timeout),completedPages:completed,plannedPages:plan.pages.length,dispatchReturned});return;}}
  if(plan.limited)delivery.record({surface:'slash',stage:'reply',outcome:'limited',completedPages:completed,plannedPages:plan.pages.length,dispatchReturned});
 };
 const dispatch=async(author:string,id:string,command:PlayerCommand):Promise<CommandResult|null>=>{const wall=clock();if(!Number.isSafeInteger(wall)||wall<0)return null;return engine.dispatch({kind:'discord',actorId:author,commandId:'discord:'+id,receivedWallMs:wall},command);};
 // Concurrency budgets govern owned execution/delivery only; engine rate and
 // receipts still decide recognition, engagement and economy. Reclaim after settle.
 const track=(kind:'admitted'|'denied'|'overloaded',author:string,limit:number,authorLimit:number,surface:DeliverySurface,run:()=>Promise<void>):Promise<void>=>{
  const pool={admitted,denied,overloaded}[kind],existing=authors.get(author);
  if(closing)return Promise.resolve();if(pool.size>=limit||(existing?.[kind]??0)>=authorLimit){delivery.record({surface,stage:'reply',outcome:'limited',completedPages:0,plannedPages:1,dispatchReturned:false});return Promise.resolve();}
  const counts=existing??{admitted:0,denied:0,overloaded:0};authors.set(author,counts);counts[kind]++;
  const work=run().catch(()=>{}).finally(()=>{pool.delete(work);counts[kind]--;if(!counts.admitted&&!counts.denied&&!counts.overloaded)authors.delete(author);});pool.add(work);return work;
 };
 const canAdmit=(author:string,control:boolean)=>admitted.size<(control?256:224)&&(authors.get(author)?.admitted??0)<(control?32:24);
 // Tasks that report completion use a private reply tied to their originating command.
 const pendingTasks=new Map<string,{taskId:string;author:string;surface:DeliverySurface;send:(message:string)=>Promise<void>}>();
 const unsubscribeTaskNotices=engine.subscribeTaskNotices?.(notice=>{
  const pending=pendingTasks.get(notice.playerId);
  if(!pending||pending.taskId!==notice.taskId)return;
  pendingTasks.delete(notice.playerId);
  if(access.allows(pending.author))void track('admitted',pending.author,256,32,pending.surface,()=>pending.send(notice.message));
 });
 function watchTask(result:CommandResult|null,author:string,surface:DeliverySurface,send:(message:string)=>Promise<void>):void {
  const playerId=result?.data?.playerId,taskId=result?.data?.entityId;
  if(!unsubscribeTaskNotices||(result?.code!=='PICKUP_WALKING'&&result?.code!=='PURCHASE_ROUTED')||!playerId||!taskId)return;
  if(engine.publicSnapshot().players.find(p=>p.id===playerId)?.task?.id!==taskId)return;
  if(!pendingTasks.has(playerId)&&pendingTasks.size>=256)pendingTasks.delete(pendingTasks.keys().next().value!);
  pendingTasks.set(playerId,{taskId,author,surface,send});
 }
 // A private line that is not a command becomes a comic bubble over the sender's character (only while it is on the field).
 const handleSpeech=(message:Message):Promise<void>=>{
  if(!access.allows(message.author.id))return Promise.resolve();
  const line=message.content.replace(/[\s\u0000-\u001f\u007f]+/gu,' ').trim();
  if(line.length===0)return Promise.resolve();
  if([...line].length>SPEECH_MAX_CHARS)return messageReply(message,`Сообщение длиннее ${SPEECH_MAX_CHARS} символов: персонаж его не покажет.`);
  engine.speak?.(message.author.id,line);
  return Promise.resolve();
 };
 const handleMessage=(message:Message):Promise<void>=>{
  if(closing||message.guildId!==null||message.channel?.type!==ChannelType.DM||message.author?.bot!==false||!discordId(message.author.id)||!discordId(message.id)||message.webhookId||message.system||typeof message.content!=='string')return Promise.resolve();
  if(!message.content.trim().startsWith('!'))return handleSpeech(message);
  if(!access.allows(message.author.id))return track('denied',message.author.id,32,2,'dm',()=>messageReply(message,accessRefusal));
  const snapshot=engine.publicSnapshot(),command=parseRussianCommand(message.content,snapshot.map.width,snapshot.map.height);
  if('code' in command)return track('denied',message.author.id,32,2,'dm',()=>messageReply(message,command.message));
  const name=command.type==='join'?heroName(message.author):undefined,named=name?{...command,displayName:name}:command;
  const limit=controlTypes.has(command.type)?256:224;
  if(!canAdmit(message.author.id,controlTypes.has(command.type)))return track('overloaded',message.author.id,32,2,'dm',()=>messageReply(message,busyRefusal));
  return track('admitted',message.author.id,limit,controlTypes.has(command.type)?32:24,'dm',async()=>{try{const result=await dispatch(message.author.id,message.id,named);
   const sent=messageReply(message,result?resultPages(result):'Команда временно недоступна. Повторите позже.',result!==null);
   watchTask(result,message.author.id,'dm',text=>sent.then(()=>messageReply(message,text,true)));
   await sent;}catch{await messageReply(message,'Не удалось подтвердить сохранение. Повторите эту же команду после восстановления игры.');}});
 };
 const handleInteraction=(interaction:ChatInputCommandInteraction):Promise<void>=>{
  if(closing||!interaction.isChatInputCommand()||interaction.guildId!==null||interaction.channel?.type!==ChannelType.DM||interaction.user?.bot!==false||!discordId(interaction.user.id)||!discordId(interaction.id)||!slashDefinitions.some(d=>d.name===interaction.commandName))return Promise.resolve();
  if(!access.allows(interaction.user.id))return track('denied',interaction.user.id,32,2,'slash',()=>interactionReply(interaction,accessRefusal));
  const snapshot=engine.publicSnapshot(),command=parseDiscordSlash(interaction.commandName,interaction.options.data,snapshot.map.width,snapshot.map.height);
  if('code' in command)return track('denied',interaction.user.id,32,2,'slash',()=>interactionReply(interaction,command.message));
  const name=command.type==='join'?heroName(interaction.user):undefined,named=name?{...command,displayName:name}:command;
  const limit=controlTypes.has(command.type)?256:224;
  if(!canAdmit(interaction.user.id,controlTypes.has(command.type)))return track('overloaded',interaction.user.id,32,2,'slash',()=>interactionReply(interaction,busyRefusal));
  return track('admitted',interaction.user.id,limit,controlTypes.has(command.type)?32:24,'slash',async()=>{
   let acknowledged=interaction.deferred||interaction.replied;
   const ackStarted=monotonicNow();if(!acknowledged)try{await transport.run(()=>interaction.deferReply(),Math.min(2500,replyTimeoutMs));acknowledged=true;}catch(error){
    if(!error||typeof error!=='object'||!('code' in error)||String(error.code)!=='40060'){delivery.record({surface:'slash',stage:'ack',outcome:outcome(error,ackStarted,Math.min(2500,replyTimeoutMs)),completedPages:0,plannedPages:1,dispatchReturned:false});return;}
    // The actual SDK leaves its flags false when Discord reports an existing ACK.
    // Preserve that remote fact privately and use the continuation edit route.
    acknowledged=true;interaction.deferred=true;
   }
   if(closing){delivery.record({surface:'slash',stage:'reply',outcome:'cancelled',completedPages:0,plannedPages:0,dispatchReturned:false});return;}
   try{const result=await dispatch(interaction.user.id,interaction.id,named);
   const sent=interactionReply(interaction,result?resultPages(result):'Команда временно недоступна. Повторите позже.',acknowledged,result!==null);
   watchTask(result,interaction.user.id,'slash',async text=>{
    await sent;
    const started=monotonicNow();
    try{await transport.run(()=>interaction.followUp({content:safeReplyText(text),allowedMentions:{parse:[],repliedUser:false}}),replyTimeoutMs);}
    catch(error){delivery.record({surface:'slash',stage:'reply',outcome:outcome(error,started,replyTimeoutMs),completedPages:0,plannedPages:1,dispatchReturned:true});}
   });
   await sent;}catch{await interactionReply(interaction,'Не удалось подтвердить сохранение. Повторите эту же команду после восстановления игры.',acknowledged);}
  });
 };
 const listeners:[string,(...args:any[])=>void][]=[];
 if(client){
  const listen=(event:string,fn:(...args:any[])=>void)=>{listeners.push([event,fn]);client!.on(event,fn);};
  const status=(value:'ready'|'connecting'|'disconnected')=>()=>{if(!closing)updateDiscordStatus(engine,value);};
  const ready=()=>{if(closing)return;updateDiscordStatus(engine,'ready');if(registerSlash&&!registration){registrationStatus('registering');registration=(async()=>{try{if(!client?.application)throw new Error('SLASH_UNAVAILABLE');const writes=await registerDiscordSlash({fetch:()=>transport.run(()=>client!.application!.commands.fetch(),registrationTimeoutMs),create:command=>transport.run(()=>client!.application!.commands.create(command),registrationTimeoutMs)});if(!closing){try{onRegistrationWrites?.(writes);}catch{}registrationStatus('ready');}}catch{registrationStatus('failed');}})();}};
  listen(Events.MessageCreate,handleMessage);listen(Events.InteractionCreate,handleInteraction);listen(Events.ClientReady,ready);listen(Events.ShardReady,status('ready'));listen(Events.ShardResume,status('ready'));listen(Events.ShardDisconnect,status('disconnected'));listen(Events.ShardReconnecting,status('connecting'));listen(Events.Invalidated,status('disconnected'));listen(Events.Error,status('disconnected'));listen(Events.ShardError,status('disconnected'));
  const attemptLogin=():void=>{try{login=client!.login(token);void login.catch(error=>{if(closing)return;if(transientLoginError(error)&&loginRetryDelaysMs.length){updateDiscordStatus(engine,'disconnected');const delay=loginRetryDelaysMs[Math.min(retryIndex,loginRetryDelaysMs.length-1)]!;retryIndex++;retryTimer=setTimeout(()=>{retryTimer=undefined;if(closing)return;updateDiscordStatus(engine,'connecting');
   // discord.js 14.27 leaves ws.destroyed=true after a failed login; reset it so close() still destroys the gateway.
   const ws=client?.ws as {destroyed?:boolean}|undefined;if(ws&&typeof ws.destroyed==='boolean')ws.destroyed=false;attemptLogin();},delay);return;}updateDiscordStatus(engine,'disconnected');if(registerSlash&&(slashStatus==='pending'||slashStatus==='registering'))registrationStatus('failed');});}catch{updateDiscordStatus(engine,'disconnected');if(registerSlash)registrationStatus('failed');}};
  updateDiscordStatus(engine,'connecting');attemptLogin();
 }
 return {handleMessage,handleInteraction,slashRegistrationStatus:()=>slashStatus,close(){if(closePromise)return closePromise;closing=true;unsubscribeTaskNotices?.();pendingTasks.clear();clearTimeout(retryTimer);transport.stop();updateDiscordStatus(engine,token?'disconnected':'disabled');if(slashStatus==='pending'||slashStatus==='registering')registrationStatus('failed');if(client)for(const [event,listener] of listeners)client.off(event,listener);
  closePromise=(async()=>{
   await Promise.allSettled([...admitted,...denied,...overloaded]);
   let destroyError:unknown,failed=false;
   try{if(client)await client.destroy();}catch(error){destroyError=error;failed=true;}
   try{await Promise.allSettled([...admitted,...denied,...overloaded,...(registration?[registration]:[]),...(login?[login]:[])]);await transport.drain();}finally{transport.release();delivery.close();}
   if(failed)throw destroyError;
  })();return closePromise;
 }};
}
