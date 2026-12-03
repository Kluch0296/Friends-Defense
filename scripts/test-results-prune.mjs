import {existsSync,readdirSync,rmSync,statSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const runPattern=/^(\d{8})-(\d{6})-\d+$/;
const loosePattern=/^(fixture-|admin-browser-|td-session-\d|ticket-3-3-production-\d)/;

// Local-time timestamp encoded in a run directory name (YYYYMMDD-HHMMSS-<pid>); NaN when the name does not match.
function stampOf(name){
 const match=runPattern.exec(name);
 if(!match)return NaN;
 const date=match[1],time=match[2];
 return new Date(+date.slice(0,4),+date.slice(4,6)-1,+date.slice(6,8),+time.slice(0,2),+time.slice(2,4),+time.slice(4,6)).getTime();
}

export function pruneTestResults({dir,keepRuns=3,runMinAgeMs=2*60*60*1000,now=Date.now()}={}){
 const result={removed:0,failed:0,freedHint:[]};
 if(!dir||!existsSync(dir))return result;
 const remove=(path,name)=>{
  try{rmSync(path,{recursive:true,force:true,maxRetries:3,retryDelay:100});result.removed++;result.freedHint.push(name);}
  catch{result.failed++;}
 };

 // Run directories: keep the newest keepRuns; older ones go only once they are past the concurrent-run protection age.
 const runsDir=join(dir,'runs');
 let runs=[];
 try{if(existsSync(runsDir))runs=readdirSync(runsDir).filter(name=>runPattern.test(name)).sort().reverse();}
 catch{result.failed++;}
 runs.forEach((name,index)=>{
  if(index<keepRuns)return;
  if(stampOf(name)<now-runMinAgeMs)remove(join(runsDir,name),'runs/'+name);
 });

 // Loose fixture entries directly under dir (known prefixes only): they are kept while fewer than keepRuns runs exist,
 // and once there are at least keepRuns runs, an entry goes when its mtime is before the start of the oldest kept run.
 // keepRuns 0 means no cutoff, so no loose entry is removed.
 const cutoff=keepRuns>0&&runs.length>=keepRuns?stampOf(runs[keepRuns-1]):null;
 let loose=[];
 try{loose=readdirSync(dir).filter(name=>loosePattern.test(name));}
 catch{result.failed++;}
 if(cutoff!==null)for(const name of loose){
  const path=join(dir,name);
  let mtime;
  try{mtime=statSync(path).mtimeMs;}
  catch{result.failed++;continue;}
  if(mtime<cutoff)remove(path,name);
 }
 return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const option=process.argv.find(arg=>arg.startsWith('--keep-runs='));
 const parsed=option?Number(option.slice('--keep-runs='.length)):3;
 const keepRuns=Number.isInteger(parsed)&&parsed>=0?parsed:3;
 const result=pruneTestResults({dir:resolve('test-results'),keepRuns});
 console.log(`test-results prune: removed ${result.removed}, failed ${result.failed}`);
}
