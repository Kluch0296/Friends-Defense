import {spawn} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import {join,relative,resolve,sep} from 'node:path';
import {pruneTestResults} from './test-results-prune.mjs';

const root=resolve('.');
const results=join(root,'test-results');
const mode=process.argv[2]??'all';
if(!['fast','acceptance','all'].includes(mode)){
 console.error(`usage: node scripts/run-tests.mjs [fast|acceptance|all]  (got ${mode})`);
 process.exit(2);
}

const pruned=pruneTestResults({dir:results});
console.log(`test-results prune: removed ${pruned.removed}, failed ${pruned.failed}`);

const pad=n=>String(n).padStart(2,'0');
const now=new Date();
const stamp=`${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const runDir=join(results,'runs',stamp+'-'+process.pid);
mkdirSync(runDir,{recursive:true});
console.log(`test run dir: ${relative(root,runDir).split(sep).join('/')}`);

const phases=[
 {name:'fast',patterns:['tests/domain/*.test.mjs','tests/integration/*.test.mjs'],concurrency:process.env.FD_TEST_CONCURRENCY??String(Math.max(1,os.availableParallelism()-1))},
 {name:'acceptance',patterns:['tests/acceptance/*.test.mjs'],concurrency:process.env.FD_ACCEPTANCE_CONCURRENCY??'3'},
].filter(phase=>mode==='all'||phase.name===mode);

let current=null;
process.on('SIGINT',()=>{
 if(current)current.kill();
 process.exit(130);
});

function runPhase(phase){
 return new Promise(resolvePhase=>{
  const started=Date.now();
  const timings=join(runDir,'timings-'+phase.name+'.json');
  const child=spawn(process.execPath,[
   '--test',
   '--test-concurrency='+phase.concurrency,
   '--test-reporter='+(process.stdout.isTTY?'spec':'tap'),
   '--test-reporter-destination=stdout',
   '--test-reporter=./scripts/test-timing-reporter.mjs',
   '--test-reporter-destination='+timings,
   ...phase.patterns,
  ],{cwd:root,stdio:'inherit',env:{...process.env}});
  current=child;
  let done=false;
  const finish=exitCode=>{
   if(done)return;
   done=true;
   current=null;
   resolvePhase({phase:phase.name,exitCode,wallMs:Date.now()-started});
  };
  child.on('error',error=>{console.error(error);finish(null);});
  child.on('exit',(code,signal)=>finish(code??(signal?null:0)));
 });
}

const results_=[];
for(const phase of phases)results_.push(await runPhase(phase));

const minSec=ms=>`${Math.floor(ms/60000)}m ${Math.floor(ms%60000/1000)}s`;
console.log('\nsummary:');
for(const r of results_)console.log(`${r.phase}: ${r.exitCode} in ${minSec(r.wallMs)}`);

const slow=[];
for(const phase of phases){
 const file=join(runDir,'timings-'+phase.name+'.json');
 try{
  if(!existsSync(file))continue;
  for(const entry of JSON.parse(readFileSync(file,'utf8')).files??[])slow.push(entry);
 }catch{}
}
slow.sort((a,b)=>(b.wallMs??b.ms)-(a.wallMs??a.ms));
console.log('slowest files:');
for(const entry of slow.slice(0,10))console.log(`  ${((entry.wallMs??entry.ms)/1000).toFixed(1)}s  ${entry.file}`);

writeFileSync(join(runDir,'summary.json'),JSON.stringify({phases:results_},null,2)+'\n');
process.exitCode=results_.some(r=>r.exitCode!==0)?1:0;
