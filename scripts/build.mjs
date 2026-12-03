import {build} from 'esbuild';
import {mkdir,copyFile,cp,rm} from 'node:fs/promises';
await mkdir('dist/public',{recursive:true});
await build({entryPoints:['src/main.ts'],outfile:'dist/main.js',bundle:true,platform:'node',target:'node24',format:'esm',packages:'external',sourcemap:false});
await build({entryPoints:['src/ops.ts'],outfile:'dist/ops.js',bundle:true,platform:'node',target:'node24',format:'esm',packages:'external',sourcemap:false});
await build({entryPoints:['web/main.ts'],outfile:'dist/public/main.js',bundle:true,platform:'browser',target:'es2022',format:'esm',charset:'utf8'});
await copyFile('web/styles.css','dist/public/styles.css');
await copyFile('public/index.html','dist/public/index.html');
// «Как играть» (/help): own page, script and styles; the script stays small (no framework), so it is minified.
await build({entryPoints:['web/help.ts'],outfile:'dist/public/help.js',bundle:true,platform:'browser',target:'es2022',format:'esm',minify:true,charset:'utf8'});
await copyFile('web/help.css','dist/public/help.css');
await copyFile('public/help.html','dist/public/help.html');
await cp('public/art','dist/public/art',{recursive:true});
await cp('public/sounds','dist/public/sounds',{recursive:true});
await cp('public/fonts','dist/public/fonts',{recursive:true});
await mkdir('dist/config',{recursive:true});
await copyFile('config/game.json','dist/config/game.json');
await rm('dist/tools',{recursive:true,force:true});await mkdir('dist/tools',{recursive:true});await cp('tools','dist/tools',{recursive:true,filter:src=>!/[\\/]art[\\/]out/.test(src)});
