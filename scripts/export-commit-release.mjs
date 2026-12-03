// Exports a git commit into a temporary tree and packages it as a release bundle. Uses only a temporary GIT_INDEX_FILE; the real index, HEAD and refs are never touched.
// Usage: node scripts/export-commit-release.mjs --commit=SHA --out=DIR [--deps=npm|none]
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,rmdirSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';

const root=fileURLToPath(new URL('..',import.meta.url));
const SOURCE_PATHS=['src','web','public','config','scripts','docs/ops','deploy','tools','package.json','package-lock.json','README.md'];

function fail(code){throw new Error(code);}

function parseArgs(argv){
 const options={commit:undefined,out:undefined,deps:'npm'};
 for(const arg of argv){
  const match=/^--(commit|out|deps)=(.+)$/.exec(arg);
  if(!match)fail('USAGE');
  options[match[1]]=match[2];
 }
 if(!/^[0-9a-f]{40}$/.test(options.commit??''))fail('USAGE');
 if(!options.out)fail('USAGE');
 if(options.deps!=='npm'&&options.deps!=='none')fail('USAGE');
 return options;
}

const stagedNames=()=>{const result=spawnSync('git',['diff','--cached','--name-only'],{cwd:root,encoding:'utf8'});if(result.status!==0)fail('GIT_INDEX_READ_FAILED');return result.stdout;};
const excluded=path=>{const base=path.split('/').pop();return /^\.env/.test(base)||base==='.discord-access.json';};

// Removes the node_modules link first (only the link itself, never the target), then the export tree and the temporary index.
function cleanup(exportDir,indexFile){
 const link=join(exportDir,'node_modules');
 try{rmdirSync(link);}catch{try{unlinkSync(link);}catch{}}
 rmSync(exportDir,{recursive:true,force:true});
 rmSync(indexFile,{force:true});
}

function exportTree(options,out,exportDir,indexFile,before){
 const env={...process.env,GIT_INDEX_FILE:indexFile};

 let result=spawnSync('git',['read-tree',options.commit],{cwd:root,env,encoding:'utf8'});
 if(result.status!==0)fail('GIT_READ_TREE_FAILED');

 const listed=spawnSync('git',['ls-tree','-r','--name-only','-z',options.commit,'--',...SOURCE_PATHS],{cwd:root,env,encoding:'utf8'});
 if(listed.status!==0)fail('GIT_LS_TREE_FAILED');
 const files=listed.stdout.split('\0').filter(Boolean).filter(path=>!excluded(path));
 if(files.length===0)fail('EXPORT_EMPTY');

 mkdirSync(exportDir,{recursive:true});
 result=spawnSync('git',['checkout-index','-f','-z','--stdin','--prefix='+exportDir.replaceAll('\\','/')+'/'],{cwd:root,env,input:files.join('\0')+'\0',encoding:'utf8'});
 if(result.status!==0)fail('GIT_CHECKOUT_FAILED');

 symlinkSync(join(root,'node_modules'),join(exportDir,'node_modules'),process.platform==='win32'?'junction':'dir');

 const packaged=spawnSync(process.execPath,['scripts/package-release.mjs','--root='+exportDir,'--out='+out,'--deps='+options.deps],{cwd:exportDir,env:{...process.env,GIT_CEILING_DIRECTORIES:dirname(exportDir)},encoding:'utf8',windowsHide:true,timeout:600000});
 if(packaged.status!==0){process.stderr.write(String(packaged.stderr).slice(0,1500)+String(packaged.stdout).slice(0,500)+"\n");fail("RELEASE_PACKAGE_FAILED");}
 const made=JSON.parse(packaged.stdout);
 const bundleName=basename(made.directory);
 const manifest=JSON.parse(readFileSync(join(made.directory,'release-manifest.json'),'utf8'));

 if(stagedNames()!==before)fail('REAL_INDEX_CHANGED');
 const receipt={format:1,commit:options.commit,bundleName,buildChecksum:manifest.buildChecksum,deps:options.deps};
 writeFileSync(join(out,'export-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
 process.stdout.write(JSON.stringify(receipt)+'\n');
 return 0;
}

function main(argv){
 const options=parseArgs(argv);
 const out=resolve(options.out);
 mkdirSync(out,{recursive:true});
 const before=stagedNames();
 const exportDir=join(tmpdir(),'fd-export-'+options.commit.slice(0,12)+'-'+randomBytes(4).toString('hex'));
 const indexFile=join(out,'export.index');
 try{return exportTree(options,out,exportDir,indexFile,before);}
 finally{cleanup(exportDir,indexFile);}
}

try{process.exitCode=main(process.argv.slice(2));}
catch(error){
 process.stderr.write('Операция остановлена: '+(error.message||'OPERATION_FAILED')+'.\n');
 process.exitCode=1;
}
