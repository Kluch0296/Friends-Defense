import {mkdirSync,readFileSync,chmodSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {parseRuntimeConfig,StartupError} from './infrastructure/runtime-config.js';
import {acquireProcessLock} from './infrastructure/process-lock.js';
import {removeStaleTemporaries} from './infrastructure/backup-files.js';
import {SQLiteStore} from './infrastructure/sqlite-store.js';
import {SCHEMA_VERSION,probeSchemaVersion} from './infrastructure/migrations.js';
import {buildIdentity} from './infrastructure/build-identity.js';
import {loadGameConfig} from './domain/config.js';
import {createEngine,engineStorageReady,engineLiveFrame} from './application/engine.js';
import {createBattleLogService} from './application/battle-log.js';
import {BattleLogStore} from './infrastructure/battle-log-store.js';
import {startBackupSchedule} from './application/backup-schedule.js';
import {gameplayDomains} from './application/gameplay.js';
import {startHttp} from './adapters/http.js';
import {helpReferenceJson} from './application/help-reference.js';
import {startSimulator} from './adapters/simulator.js';
import {startDiscord} from './adapters/discord.js';
import {loadDiscordAccess} from './adapters/discord-access.js';
import {createPlayerAuth,discordOAuthPort} from './adapters/player-auth.js';
import {bindPresentationLink} from './application/presentation-link.js';
import {createRuntimeMetrics,countingStore,formatMetricsLine} from './application/runtime-metrics.js';
import {randomUUID} from 'node:crypto';
let battleStore:BattleLogStore|undefined;let battles:ReturnType<typeof createBattleLogService>|undefined;let release:(()=>void)|undefined;let engine:Awaited<ReturnType<typeof createEngine>>|undefined;let http:Awaited<ReturnType<typeof startHttp>>|undefined;let simulator:Awaited<ReturnType<typeof startSimulator>>|undefined;let discord:ReturnType<typeof startDiscord>|undefined;let timer:ReturnType<typeof setInterval>|undefined;let metricsTimer:ReturnType<typeof setInterval>|undefined;let loop:ReturnType<typeof monitorEventLoopDelay>|undefined;let schedule:ReturnType<typeof startBackupSchedule>|undefined;let stopping=false;let stopPromise:Promise<void>|undefined;
function stop():Promise<void>{if(stopping)return stopPromise??Promise.resolve();stopping=true;stopPromise=(async()=>{schedule?.stop();if(metricsTimer)clearInterval(metricsTimer);loop?.disable();if(timer)clearInterval(timer);await Promise.allSettled([discord?.close(),simulator?.close(),http?.close()]);try{await engine?.close();}finally{try{battles?.close();}catch{}try{battleStore?.close();}catch{}release?.();}})();return stopPromise;}
try {
 const config=parseRuntimeConfig(process.argv.slice(2));const gameConfig=loadGameConfig(JSON.parse(readFileSync(new URL('./config/game.json',import.meta.url),'utf8')));
 mkdirSync(config.dataDir,{recursive:true,mode:0o700});if(process.platform!=='win32')chmodSync(config.dataDir,0o700);release=acquireProcessLock(config.dataDir);const stale=removeStaleTemporaries(config.dataDir);if(stale)console.log('Очистка: удалено временных файлов прерванных операций: '+stale+'.');
 const identity=buildIdentity(new URL(import.meta.url),gameConfig,new URL('../package.json',import.meta.url));const dbFile=join(config.dataDir,'world.sqlite');
 const access=loadDiscordAccess(config.discordAccessFile);
 let store:SQLiteStore;try{store=new SQLiteStore(dbFile,{configChecksum:identity.configChecksum,buildChecksum:identity.buildChecksum,appVersion:identity.appVersion},gameConfig);}catch{const v=probeSchemaVersion(dbFile);throw new Error(v!==null&&v>SCHEMA_VERSION?'SCHEMA_NEWER':'STORAGE_INVALID');}const metrics=createRuntimeMetrics(Date.now());try{engine=await createEngine({store:countingStore(store,()=>metrics.recordCommit()),config:gameConfig,clock:{wallNow:()=>Date.now(),monotonicNow:()=>performance.now()},testMode:config.trustedSimulator,discordStatus:config.discordToken?'disconnected':'disabled',domains:gameplayDomains(),allowsRosterReplacement:access.allows});}catch{store.close();throw new Error('WORLD_RESTORE_FAILED');}
 bindPresentationLink(engine,config.publicOrigin);
 try{battleStore=new BattleLogStore(join(config.dataDir,'battle-logs.sqlite'));}catch(error){console.error('Лог боя: файл не открыт ('+String((error as {code?:unknown}|null)?.code??(error instanceof Error?error.message:'ошибка')).slice(0,64)+'); игра работает без лога боёв.');}
 battles=battleStore?createBattleLogService({store:battleStore,log:console.log,error:console.error,wallNow:()=>Date.now()}):undefined;
 if(config.trustedSimulator&&!engine.publicSnapshot().testMode){const result=await engine.dispatch({kind:'admin',actorId:'admin',commandId:'admin:simulator-start-'+randomUUID(),receivedWallMs:Date.now()},{type:'admin-test-mode',enabled:true});if(!result.ok)throw new Error('WORLD_RESTORE_FAILED');}
 console.log(access.state==='loaded'?'Discord-доступ: список загружен, участников: '+access.count:access.state==='empty'?'Discord-доступ: список пуст — доступ закрыт для всех':access.state==='missing'?'Discord-доступ: файл списка не найден — доступ закрыт для всех':'Discord-доступ: список не прочитан (неверный формат) — доступ закрыт для всех');
 const player=createPlayerAuth({clientId:config.discordClientId,publicOrigin:config.publicOrigin,cookieSecure:config.cookieSecure,access,oauth:config.discordClientId?discordOAuthPort({clientId:config.discordClientId,clientSecret:config.discordClientSecret}):null,sessionFile:join(config.dataDir,'player-sessions.json')});
 console.log(player.enabled?'Вход через Discord: включён, адрес возврата '+player.redirectUri:!config.discordClientId?'Вход через Discord: выключен (DISCORD_CLIENT_ID пуст).':access.state!=='loaded'?'Вход через Discord: выключен — список доступа не загружен.':'Вход через Discord: выключен — PUBLIC_ORIGIN должен быть https.');
 discord=startDiscord(engine,{token:config.discordToken,access,replyTimeoutMs:15000,registerSlash:true,registrationTimeoutMs:config.discordRegisterTimeoutMs,onRegistrationStatus:status=>console.log('Discord-команды: '+status),onRegistrationWrites:count=>console.log('Discord-команды: обновлено '+count),onDelivery:summary=>console.error('Discord-доставка: '+JSON.stringify(summary))});
 const helpJson=helpReferenceJson(gameConfig);if(helpJson===undefined)console.error('HELP_REFERENCE_UNAVAILABLE: справка «Как играть» не построена; /api/help отвечает 404, игра и сайт работают.');
 http=await startHttp(engine,config,fileURLToPath(new URL('./public',import.meta.url)),gameConfig.limits,gameConfig.publication,{...(helpJson===undefined?{}:{helpJson}),player,...(battleStore?{battles:battleStore}:{})});if(config.trustedSimulator)simulator=await startSimulator(engine,config);
 timer=setInterval(()=>{const started=performance.now();void engine!.advance(Date.now(),started).then(()=>{metrics.recordPump(performance.now()-started);battles?.observe(engineLiveFrame(engine!));if(!stopping&&!engineStorageReady(engine!)){console.error('STORAGE_UNAVAILABLE: мир заморожен; требуется проверенный перезапуск.');void stop().then(()=>{process.exitCode=1;});}});},50);
 console.log('Готово: лагерь открыт для наблюдения. Discord: '+engine.adminSnapshot().admin.discordStatus);
 if(!config.discordToken)console.log('Discord выключен: DISCORD_TOKEN пуст. Игра, сайт и сохранение работают; бот не подключается — это деградированная готовность, перезапуск не нужен.');
 loop=monitorEventLoopDelay({resolution:10});loop.enable();metricsTimer=setInterval(()=>{const m=process.memoryUsage();const s=http?.stats()??{spectators:0,connections:0};const has=loop!.count>0;const sample={rssBytes:m.rss,maxRssBytes:process.resourceUsage().maxRSS*1024,heapUsedBytes:m.heapUsed,eventLoopP99Ms:has?loop!.percentile(99)/1e6:null,eventLoopMaxMs:has?loop!.max/1e6:null,spectators:s.spectators,connections:s.connections};loop!.reset();console.log(formatMetricsLine(metrics.window(sample,Date.now())));},60000);
 schedule=startBackupSchedule({engine:engine!,directory:join(config.dataDir,'backups'),wallNow:()=>Date.now(),timers:{set:(fn,ms)=>setTimeout(fn,ms),clear:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>)},onResult:result=>{if(result.ok){console.log('Резервная копия: создана '+result.file+', ревизия '+result.revision+'.');if(result.pruned===null)console.error('Резервная копия: старые онлайн-копии не удалены (ошибка).');else if(result.pruned>0)console.log('Резервная копия: удалено старых онлайн-копий: '+result.pruned+' (хранятся последние 3).');}else console.error('Резервная копия: ошибка '+result.code+'.');}});
 if(config.trustedSimulator)console.log('Тестовый режим: доверенный локальный оператор включён.');
 for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,()=>{void stop().then(()=>{console.log('Остановка по сигналу '+signal+': мир сохранён, блокировка снята.');process.exitCode=0;}).catch(()=>{console.error('Остановка завершена: STORAGE_UNAVAILABLE. Сохранение требует проверки.');process.exitCode=1;});});
} catch(error) {
 try{await stop();}catch{}const code=error instanceof StartupError?error.code:error instanceof Error&&['OWNER_LIVE','OWNER_UNCERTAIN','STORAGE_INVALID','SCHEMA_NEWER','WORLD_RESTORE_FAILED','HTTP_START_FAILED','INVALID_CONFIG'].includes(error.message)?error.message:'STARTUP_FAILED';
 console.error('Запуск остановлен: '+code+'. Сохранённый мир не заменён.');if(code==='SCHEMA_NEWER')console.error('Схема базы новее этой сборки (поддерживается до '+SCHEMA_VERSION+'). Запустите сборку, создавшую базу, или восстановите подходящую резервную копию.');process.exitCode=1;
}
