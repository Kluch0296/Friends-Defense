import {relative,sep} from 'node:path';

// Custom node:test reporter: per-file timing of top-level tests, emitted as JSON when the run ends.
export default async function*(source){
 const tests=[],wallByFile=new Map();
 for await(const event of source){
  if((event.type==='test:pass'||event.type==='test:fail')&&event.data.nesting===0){
   tests.push({file:event.data.file,name:event.data.name,ms:event.data.details?.duration_ms??0,ok:event.type==='test:pass'});
  }
  // One test:summary per test file carries that file's full process wall time; the overall summary has no file.
  if(event.type==='test:summary'&&event.data.file){
   wallByFile.set(relative(process.cwd(),event.data.file).split(sep).join('/'),event.data.duration_ms);
  }
 }
 const byFile=new Map();
 for(const test of tests){
  const file=test.file?relative(process.cwd(),test.file).split(sep).join('/'):'(unknown)';
  if(!byFile.has(file))byFile.set(file,{file,ms:0,wallMs:wallByFile.get(file)??null,tests:0,failed:0});
  const entry=byFile.get(file);
  entry.ms+=test.ms;
  entry.tests++;
  if(!test.ok)entry.failed++;
 }
 const files=[...byFile.values()].sort((a,b)=>(b.wallMs??b.ms)-(a.wallMs??a.ms));
 yield JSON.stringify({files},null,2)+'\n';
}
