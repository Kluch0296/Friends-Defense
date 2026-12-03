// Monospace tables for Discord replies: a ``` code block, columns joined by ' | ',
// a '-+-' separator row, numbers right-aligned. Lines stay narrow for phones.
export const TABLE_MAX_WIDTH=43;
const FENCE='```';
export type TableSpec={head:readonly string[];right:readonly number[]};
export type TableBlock={kind:'table';head:string;sep:string;rows:string[]};
export type Block=string|TableBlock;
// Nothing is escaped inside a code block; only a backtick could close it early and a line break would split a row.
export const cell=(value:string):string=>value.normalize('NFC').replace(/`/gu,'ˋ').replace(/\s+/gu,' ').trim();
// A player-controlled name next to inline code: a backtick there would close the code span early.
export const plainName=(value:string):string=>value.replace(/`/gu,'ˋ');
const width=(text:string)=>[...text].length;
const pad=(text:string,size:number,right:boolean)=>{const gap=' '.repeat(Math.max(0,size-width(text)));return right?gap+text:text+gap;};
// Null when a row would be wider than TABLE_MAX_WIDTH; the caller then shows those records as text lines.
export function table(spec:TableSpec,rows:readonly (readonly string[])[]):TableBlock|null {
 const all=[spec.head.map(cell),...rows.map(row=>spec.head.map((_,i)=>cell(row[i]??'')))];
 const sizes=spec.head.map((_,i)=>Math.max(...all.map(row=>width(row[i]!))));
 const line=(row:string[])=>row.map((value,i)=>pad(value,sizes[i]!,spec.right.includes(i))).join(' | ').trimEnd();
 const result:TableBlock={kind:'table',head:line(all[0]!),sep:sizes.map(size=>'-'.repeat(size)).join('-+-'),rows:all.slice(1).map(line)};
 return [result.head,result.sep,...result.rows].every(text=>width(text)<=TABLE_MAX_WIDTH)?result:null;
}
// Packs lines and tables onto pages of at most `max` units. A table never splits inside a row:
// when it does not fit, the block is closed and continues on the next page with its header again.
export function layoutBlocks(blocks:readonly Block[],max:number):string[] {
 const pages:string[]=[];let page='';
 for(const block of blocks){
  if(typeof block==='string'){if(block.length>max)throw new Error('GENERATED_FIELD_TOO_LARGE');if(page&&page.length+1+block.length>max){pages.push(page);page='';}page+=(page?'\n':'')+block;continue;}
  let rows=block.rows;
  while(rows.length){
   const room=max-(page?page.length+1:0);let text=FENCE+'\n'+block.head+'\n'+block.sep,take=0;
   while(take<rows.length&&text.length+1+rows[take]!.length+1+FENCE.length<=room){text+='\n'+rows[take];take++;}
   if(!take){if(!page)throw new Error('GENERATED_FIELD_TOO_LARGE');pages.push(page);page='';continue;}
   page+=(page?'\n':'')+text+'\n'+FENCE;rows=rows.slice(take);if(rows.length){pages.push(page);page='';}
  }
 }
 if(page)pages.push(page);return pages;
}
