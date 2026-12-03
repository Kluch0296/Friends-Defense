import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {GameConfig} from '../domain/config.js';
export interface BuildIdentity {appVersion:string;buildChecksum:string;configChecksum:string}
const sha256=(data:string|Buffer):string=>createHash('sha256').update(data).digest('hex');
// buildChecksum and configChecksum match the values main.ts writes into backup metadata.
export function buildIdentity(mainJs:string|URL,gameConfig:GameConfig,packageJson:string|URL):BuildIdentity {
 const buildChecksum=sha256(readFileSync(mainJs));
 const configChecksum=sha256(JSON.stringify(gameConfig));
 let appVersion='unknown';
 try{const version=(JSON.parse(readFileSync(packageJson,'utf8')) as {version?:unknown}).version;if(typeof version==='string'&&version.length>0&&version.length<=64)appVersion=version;}catch{}
 return {appVersion,buildChecksum,configChecksum};
}
