import {selectedOrigin} from '../application/selected-origin.js';
import {parseEnv} from 'node:util';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
export interface RuntimeConfig {discordToken:string;adminToken:string;host:string;port:number;dataDir:string;publicOrigin:string;cookieSecure:boolean;trustedSimulator:boolean;discordAccessFile:string;discordRegisterTimeoutMs:number;discordClientId:string;discordClientSecret:string;source:'file'|'service'}
export class StartupError extends Error {constructor(public readonly code:string){super(code);}}
export function parseRuntimeConfig(args:readonly string[],service:NodeJS.ProcessEnv=process.env,cwd=process.cwd()):RuntimeConfig {
 const files=args.filter(a=>a.startsWith('--config-env='));const services=args.filter(a=>a==='--service-env');const access=args.filter(a=>a.startsWith('--discord-access-file='));const registrationTimeout=args.filter(a=>a.startsWith('--discord-register-timeout-ms='));
 if(files.length+services.length!==1||files.length>1||services.length>1||args.some(a=>a!=='--service-env'&&a!=='--trusted-simulator'&&!a.startsWith('--config-env=')&&!a.startsWith('--discord-access-file=')&&!a.startsWith('--discord-register-timeout-ms='))||args.filter(a=>a==='--trusted-simulator').length>1||files.some(a=>a==='--config-env=')||access.length>1||access.some(a=>!a.slice(22)||a.includes('\0')))throw new StartupError('CONFIG_SOURCE_REQUIRED');
 const timeoutText=registrationTimeout[0]?.slice(30)??'5000';if(registrationTimeout.length>1||!/^[1-9][0-9]*$/.test(timeoutText)||Number(timeoutText)>300000)throw new StartupError('INVALID_DISCORD_REGISTRATION_TIMEOUT');
 let env:Record<string,string|undefined>;if(files.length){try{env=parseEnv(readFileSync(resolve(cwd,files[0]!.slice(13)),'utf8'));}catch{throw new StartupError('CONFIG_FILE_UNREADABLE');}}else env=service;
 const adminToken=env.ADMIN_TOKEN??'';if(adminToken.length<32||adminToken.length>512||adminToken.trim()!==adminToken||/[\u0000-\u001f]/u.test(adminToken))throw new StartupError('ADMIN_TOKEN_REQUIRED');
 const portText=env.PORT??'8082';if(!/^[1-9][0-9]*$/.test(portText)||Number(portText)>65535)throw new StartupError('INVALID_PORT');
 const host=env.HOST??'127.0.0.1';if(!host||host.length>253||!/^[-a-zA-Z0-9.:]+$/.test(host))throw new StartupError('INVALID_HOST');
 const publicOrigin=env.PUBLIC_ORIGIN??'http://127.0.0.1:8082';if(!selectedOrigin(publicOrigin))throw new StartupError('INVALID_ORIGIN');
 const secure=env.COOKIE_SECURE??'false';if(!['true','false'].includes(secure))throw new StartupError('INVALID_COOKIE_SECURE');
 const data=env.DATA_DIR??'./data';if(!data||data.includes('\0'))throw new StartupError('INVALID_DATA_DIR');
 const token=env.DISCORD_TOKEN??'';if(token.length>512||/[\u0000-\u001f]/u.test(token))throw new StartupError('INVALID_DISCORD_TOKEN');
 const clientId=env.DISCORD_CLIENT_ID??'',clientSecret=env.DISCORD_CLIENT_SECRET??'';if((clientId==='')!==(clientSecret===''))throw new StartupError('INVALID_DISCORD_OAUTH');
 if(clientId!==''&&(!/^[0-9]{1,32}$/.test(clientId)||clientSecret.length<1||clientSecret.length>256||/[\s\u0000-\u001f\u007f]/u.test(clientSecret)))throw new StartupError('INVALID_DISCORD_OAUTH');
 return {discordClientId:clientId,discordClientSecret:clientSecret,discordToken:token,adminToken,host,port:Number(portText),dataDir:resolve(cwd,data),publicOrigin,cookieSecure:secure==='true',trustedSimulator:args.includes('--trusted-simulator'),discordAccessFile:resolve(cwd,access[0]?.slice(22)??'.discord-access.json'),discordRegisterTimeoutMs:Number(timeoutText),source:files.length?'file':'service'};
}
