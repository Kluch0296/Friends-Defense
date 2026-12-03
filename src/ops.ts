import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadGameConfig} from './domain/config.js';
import {buildIdentity} from './infrastructure/build-identity.js';
import {backupDataDir,listCycleSaves,OpsError,opsFailureText,readBackupMetadata,restoreBackup,restoreCycleSave,sha256File,verifyBackup,type BackupMetadata} from './infrastructure/backup-files.js';
import {probeSchemaVersion,SCHEMA_VERSION} from './infrastructure/migrations.js';
import {parseRuntimeConfig,StartupError} from './infrastructure/runtime-config.js';

// Operator CLI: one JSON line on stdout on success; a single error code on stderr with exit 1 otherwise. Never imports adapters, ws or discord.js.
class CliError extends Error {constructor(public readonly code:string){super(code);}}
const usage=()=>new CliError('USAGE');

// Option name to whether it takes a value (--name=VALUE) or is a bare flag.
const commandOptions=new Map<string,Map<string,boolean>>([
 ['version',new Map()],
 ['check',new Map()],
 ['backup',new Map([['out',true]])],
 ['verify',new Map([['backup',true]])],
 ['restore',new Map([['backup',true],['save',true],['allow-build-mismatch',false]])],
 ['saves',new Map()],
 ['verify-release',new Map([['root',true]])],
 ['backup-status',new Map([['max-age-hours',true]])],
]);
const sourceCommands=new Set(['check','backup','restore','saves','backup-status']);
const buildHint='Копия создана другой сборкой или настройкой игры; для осознанного восстановления добавьте --allow-build-mismatch.';
const hints:Record<string,string>={
 OWNER_LIVE:'Служба ещё использует этот каталог данных: остановите её и повторите.',
 SCHEMA_NEWER:'База создана более новой версией: используйте соответствующую сборку.',
 BACKUP_SCHEMA_NEWER:'База создана более новой версией: используйте соответствующую сборку.',
 BACKUP_BUILD_MISMATCH:buildHint,
 BACKUP_CONFIG_MISMATCH:buildHint,
 RESTORE_FAILED:'Восстановление прервано: прежние файлы мира возвращены из replaced-*, если это было возможно. Проверьте каталог данных перед запуском службы.',
 RESTORE_ROLLBACK_INCOMPLETE:'Восстановление прервано, и не все прежние файлы мира вернулись: они лежат в каталоге replaced-* (путь ниже). Не запускайте службу; перенесите их обратно в каталог данных вручную (backup-restore.md).',
 BACKUP_CHECKSUM_MISMATCH:'Контрольная сумма копии не совпадает с метаданными: копия повреждена или подменена, ничего не перенесено. Выберите другую копию.',
 SAVE_NOT_FOUND:'Сохранение с таким номером не найдено: посмотрите список командой saves.',
 SAVE_INVALID:'Сохранение повреждено (контрольная сумма или проверка мира): выберите другое.',
 SAVE_UNLOADABLE:'Служба не открыла бы мир после этого восстановления (например, у игроков сохранения нет привязок аккаунтов ни в базе, ни в replaced-*): база не изменена. Выберите сохранение с restorable=true или верните replaced-*/world.sqlite вручную (backup-restore.md).',
 SCHEMA_OLDER:'База ещё не обновлена до схемы 5: один раз запустите службу этой сборкой, затем повторите.',
 CONFIG_SOURCE_REQUIRED:'Укажите ровно один источник среды: --config-env=ПУТЬ или --service-env.',
 BACKUP_NONE:'Резервных копий в DATA_DIR/backups нет: проверьте журнал службы (строки «Резервная копия»).',
 BACKUP_STALE:'Последняя резервная копия старше допустимого: проверьте журнал службы и место на диске.',
 RELEASE_MODIFIED:'Комплект изменён, повреждён или неполон: загрузите его заново из проверенного источника.',
 RELEASE_MANIFEST_INVALID:'Файл release-manifest.json отсутствует или некорректен: проверку запускайте из каталога комплекта.',
 USAGE:'Использование: version | check | backup [--out=DIR] | verify --backup=FILE | restore --backup=FILE [--allow-build-mismatch] | restore --save=N | saves | backup-status [--max-age-hours=N] | verify-release; для check, backup, restore, saves и backup-status укажите --config-env=ПУТЬ или --service-env.',
};
const passthrough=new Set(['OWNER_LIVE','OWNER_UNCERTAIN']);

function codeOf(error:unknown):string {
 if(error instanceof CliError||error instanceof OpsError||error instanceof StartupError)return error.code;
 if(error instanceof Error&&passthrough.has(error.message))return error.message;
 return 'OPERATION_FAILED';
}

function parse(command:string,args:readonly string[]):{options:Map<string,string|true>;sources:string[]} {
 const allowed=commandOptions.get(command);
 if(!allowed)throw usage();
 const options=new Map<string,string|true>();const sources:string[]=[];
 for(const arg of args){
  if(arg.startsWith('--config-env')||arg==='--service-env'){sources.push(arg);continue;}
  const match=/^--([a-z-]+)(=(.+))?$/.exec(arg);
  if(!match)throw usage();
  const name=match[1]!;const takesValue=allowed.get(name);
  if(takesValue===undefined||options.has(name)||takesValue!==(match[2]!==undefined))throw usage();
  options.set(name,takesValue?match[3]!:true);
 }
 if(sources.length&&!sourceCommands.has(command))throw usage();
 return {options,sources};
}

const gameConfig=()=>loadGameConfig(JSON.parse(readFileSync(new URL('./config/game.json',import.meta.url),'utf8')));
function identity() {
 return buildIdentity(new URL('./main.js',import.meta.url),gameConfig(),new URL('../package.json',import.meta.url));
}

function requiredValue(options:Map<string,string|true>,name:string):string {
 const value=options.get(name);
 if(typeof value!=='string')throw usage();
 return value;
}

// Release bundle check: manifest entries, SHA256SUMS, the node_modules aggregate and the build identity must match, with no extra files.
interface ReleaseEntry {path:string;bytes:number;sha256:string}
interface ReleaseManifest {format:number;name:string;version:string;buildChecksum:string;dependencies:{nodeModules:{files:number;sha256:string}|null;prunedTypeDeclarations:number};files:ReleaseEntry[]}
const releaseMarkers=new Set(['release-manifest.json','SHA256SUMS']);

// Lists every entry below relative; the top-level node_modules is listed only when asked for.
function listTree(root:string,relative:string,out:{path:string;file:boolean;symlink:boolean}[]):void {
 for(const entry of readdirSync(relative?join(root,...relative.split('/')):root,{withFileTypes:true})){
  if(!relative&&entry.name==='node_modules')continue;
  const path=relative?relative+'/'+entry.name:entry.name;
  if(entry.isSymbolicLink()){out.push({path,file:false,symlink:true});continue;}
  if(entry.isDirectory()){listTree(root,path,out);continue;}
  out.push({path,file:entry.isFile(),symlink:false});
 }
}

function verifyRelease(root:string):Record<string,unknown> {
 const modified=()=>new CliError('RELEASE_MODIFIED');
 let manifest:ReleaseManifest;
 try{manifest=JSON.parse(readFileSync(join(root,'release-manifest.json'),'utf8')) as ReleaseManifest;}
 catch{throw new CliError('RELEASE_MANIFEST_INVALID');}
 if(!manifest||manifest.format!==1||typeof manifest.name!=='string'||typeof manifest.version!=='string'||typeof manifest.buildChecksum!=='string'||!Array.isArray(manifest.files))throw new CliError('RELEASE_MANIFEST_INVALID');
 const expected=new Map<string,ReleaseEntry>();
 for(const entry of manifest.files){
  if(!entry||typeof entry.path!=='string'||typeof entry.bytes!=='number'||typeof entry.sha256!=='string')throw new CliError('RELEASE_MANIFEST_INVALID');
  const parts=entry.path.split('/');
  if(parts.some(part=>part===''||part==='.'||part==='..')||entry.path.includes('\\')||releaseMarkers.has(entry.path)||expected.has(entry.path))throw new CliError('RELEASE_MANIFEST_INVALID');
  expected.set(entry.path,entry);
 }
 for(const entry of expected.values()){
  const full=join(root,...entry.path.split('/'));
  if(!existsSync(full))throw modified();
  const st=lstatSync(full);
  if(!st.isFile()||st.size!==entry.bytes||sha256File(full)!==entry.sha256)throw modified();
 }
 const tree:{path:string;file:boolean;symlink:boolean}[]=[];
 listTree(root,'',tree);
 for(const item of tree){
  if(item.symlink)throw modified();
  if(releaseMarkers.has(item.path))continue;
  if(!expected.has(item.path)||!item.file)throw modified();
 }
 const sumsFile=join(root,'SHA256SUMS');
 if(!existsSync(sumsFile))throw modified();
 const sums=new Map<string,string>();
 for(const line of readFileSync(sumsFile,'utf8').split(/\r?\n/)){
  if(line==='')continue;
  const match=/^([0-9a-f]{64}) {2}(.+)$/.exec(line);
  if(!match||sums.has(match[2]!))throw modified();
  sums.set(match[2]!,match[1]!);
 }
 if(sums.size!==expected.size)throw modified();
 for(const entry of expected.values())if(sums.get(entry.path)!==entry.sha256)throw modified();
 const nodeModules=manifest.dependencies?.nodeModules??null;
 const pruned=manifest.dependencies?.prunedTypeDeclarations;
 if(typeof pruned!=='number'||!Number.isInteger(pruned)||pruned<0||(nodeModules===null&&pruned!==0))throw new CliError('RELEASE_MANIFEST_INVALID');
 const nodeModulesRoot=join(root,'node_modules');
 if(nodeModules===null){
  if(existsSync(nodeModulesRoot))throw modified();
 }else{
  if(!existsSync(nodeModulesRoot))throw modified();
  const deps:{path:string;file:boolean;symlink:boolean}[]=[];
  listTree(root,'node_modules',deps);
  const lines:[string,string][]=[];
  for(const item of deps){
   if(item.symlink)throw modified();
   if(item.file)lines.push([item.path,sha256File(join(root,...item.path.split('/')))]);
  }
  lines.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const digest=createHash('sha256').update(lines.map(([path,hash])=>path+'\t'+hash+'\n').join('')).digest('hex');
  if(lines.length!==nodeModules.files||digest!==nodeModules.sha256)throw modified();
 }
 const main=join(root,'dist','main.js');
 if(!existsSync(main)||sha256File(main)!==manifest.buildChecksum)throw modified();
 return {ok:true,name:manifest.name,version:manifest.version,files:manifest.files.length};
}

// Read-only: no lock, no SQLite open, nothing written. Checks the newest valid copy's checksum and age.
const backupFilePattern=/^world-\d{8}T\d{6}Z-(online|offline)\.sqlite$/;
const defaultMaxAgeHours=26;

function maxAgeHours(options:Map<string,string|true>):number {
 const value=options.get('max-age-hours');
 if(value===undefined)return defaultMaxAgeHours;
 if(typeof value!=='string'||!/^\d+$/.test(value))throw usage();
 const hours=Number(value);
 if(hours<1||hours>720)throw usage();
 return hours;
}

function backupStatus(dataDir:string,maxHours:number):Record<string,unknown> {
 const directory=join(dataDir,'backups');
 const names=existsSync(directory)?readdirSync(directory).filter(name=>backupFilePattern.test(name)):[];
 let totalBytes=0,invalid=0;
 const valid:{file:string;metadata:BackupMetadata}[]=[];
 for(const name of names){
  const file=join(directory,name);
  // A dangling link or a file removed during the scan is an invalid copy, not a failed command; a negative age is reported as it is.
  let size:number;
  try{size=statSync(file).size;}catch{invalid++;continue;}
  totalBytes+=size;
  try{valid.push({file,metadata:readBackupMetadata(file)});}catch{invalid++;}
 }
 valid.sort((a,b)=>b.metadata.createdWallMs-a.metadata.createdWallMs);
 const newest=valid[0];
 if(newest===undefined)throw new CliError('BACKUP_NONE');
 if(sha256File(newest.file)!==newest.metadata.databaseChecksum)throw new CliError('BACKUP_CHECKSUM_MISMATCH');
 const ageMs=Date.now()-newest.metadata.createdWallMs;
 if(ageMs>maxHours*3600e3)throw new CliError('BACKUP_STALE');
 const {kind,createdAtUtc,revision,schemaVersion}=newest.metadata;
 return {ok:true,count:valid.length,invalid,totalBytes,newest:{kind,createdAtUtc,ageHours:Math.round(ageMs/3600e3*10)/10,revision,schemaVersion}};
}

async function run(command:string,args:readonly string[]):Promise<Record<string,unknown>> {
 const {options,sources}=parse(command,args);
 switch(command){
  case 'version':{
   const id=identity();
   return {ok:true,appVersion:id.appVersion,schemaVersion:SCHEMA_VERSION,buildChecksum:id.buildChecksum,configChecksum:id.configChecksum,node:process.version};
  }
  case 'check':{
   const config=parseRuntimeConfig(sources,process.env,process.cwd());
   const file=join(config.dataDir,'world.sqlite');
   let world:{state:'absent'|'older'|'current';schemaVersion:number|null};
   if(!existsSync(file))world={state:'absent',schemaVersion:null};
   else{
    const version=probeSchemaVersion(file);
    if(version===null)throw new OpsError('INVALID_SCHEMA');
    if(version>SCHEMA_VERSION)throw new OpsError('SCHEMA_NEWER');
    world={state:version===SCHEMA_VERSION?'current':'older',schemaVersion:version};
   }
   return {ok:true,source:config.source,host:config.host,port:config.port,publicOrigin:config.publicOrigin,cookieSecure:config.cookieSecure,discord:config.discordToken?'enabled':'disabled',adminToken:'present',dataDir:config.dataDir,world};
  }
  case 'backup':{
   const config=parseRuntimeConfig(sources,process.env,process.cwd());
   const id=identity();
   const out=options.get('out');
   const destinationDir=typeof out==='string'?resolve(process.cwd(),out):join(config.dataDir,'backups');
   const {file,summary}=await backupDataDir({dataDir:config.dataDir,destinationDir,identity:id});
   return {ok:true,file,schemaVersion:summary.metadata.schemaVersion,revision:summary.metadata.revision,databaseChecksum:summary.metadata.databaseChecksum};
  }
  case 'verify':{
   const summary=verifyBackup(resolve(process.cwd(),requiredValue(options,'backup')),gameConfig());
   return {ok:true,...summary};
  }
  case 'restore':{
   // Exactly one source: a backup file or a start-of-cycle save (8.3a); the build check does not apply to saves.
   if(options.has('backup')===options.has('save'))throw usage();
   if(options.has('save')){
    if(options.has('allow-build-mismatch'))throw usage();
    const raw=requiredValue(options,'save');
    if(!/^[1-9]\d{0,15}$/.test(raw))throw usage();
    const config=parseRuntimeConfig(sources,process.env,process.cwd());
    const saved=restoreCycleSave({dataDir:config.dataDir,seq:Number(raw),config:gameConfig()});
    return {ok:true,source:'save',seq:saved.seq,revision:saved.revision,wave:saved.wave,gameMs:saved.gameMs,replacedDirectory:saved.replacedDirectory};
   }
   const config=parseRuntimeConfig(sources,process.env,process.cwd());
   const id=identity();
   const result=restoreBackup({dataDir:config.dataDir,backupFile:resolve(process.cwd(),requiredValue(options,'backup')),identity:id,allowBuildMismatch:options.has('allow-build-mismatch'),config:gameConfig()});
   return {ok:true,schemaVersion:result.metadata.schemaVersion,revision:result.metadata.revision,replacedDirectory:result.replacedDirectory};
  }
  case 'saves':{
   const config=parseRuntimeConfig(sources,process.env,process.cwd());
   return {ok:true,saves:listCycleSaves(config.dataDir)};
  }
  case 'backup-status':{
   const maxHours=maxAgeHours(options);
   const config=parseRuntimeConfig(sources,process.env,process.cwd());
   return backupStatus(config.dataDir,maxHours);
  }
  case 'verify-release':{
   const rootOption=options.get('root');
   const root=typeof rootOption==='string'?resolve(process.cwd(),rootOption):fileURLToPath(new URL('..',import.meta.url));
   return verifyRelease(root);
  }
  default:
   throw usage();
 }
}

async function main(argv:readonly string[]):Promise<number> {
 const [command='',...args]=argv;
 try{
  const result=await run(command,args);
  process.stdout.write(JSON.stringify(result)+'\n');
  return 0;
 }catch(error){
  const code=codeOf(error);
  process.stderr.write(opsFailureText(code,hints[code],error instanceof OpsError?error.detail:undefined));
  return 1;
 }
}

void main(process.argv.slice(2)).then(code=>{process.exitCode=code;});
