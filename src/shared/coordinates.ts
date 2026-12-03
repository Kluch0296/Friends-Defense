import type {Cell} from './contracts.js';
export const COORDINATE_ALPHABET = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
export class CoordinateError extends Error {constructor(public readonly code:'INVALID_COORDINATE'|'OUT_OF_BOUNDS'){super(code)}}
export function parseCoordinate(input:string,width:number,height:number):Cell {
 const match=/^([А-ЯЁ]+)([1-9][0-9]*)$/u.exec(input.normalize('NFC').trim().toUpperCase());
 if(!match) throw new CoordinateError('INVALID_COORDINATE');
 let column=0;
 for(const ch of match[1]!) {const i=COORDINATE_ALPHABET.indexOf(ch); if(i<0)throw new CoordinateError('INVALID_COORDINATE'); column=column*33+i+1; if(!Number.isSafeInteger(column))throw new CoordinateError('OUT_OF_BOUNDS');}
 const row=Number(match[2]);if(column>width||row>height||!Number.isSafeInteger(row))throw new CoordinateError('OUT_OF_BOUNDS');
 return {x:column-1,y:row-1};
}
export function formatCoordinate(cell:Cell):string {
 if(!Number.isSafeInteger(cell.x)||!Number.isSafeInteger(cell.y)||cell.x<0||cell.y<0)throw new CoordinateError('INVALID_COORDINATE');
 let n=cell.x+1,text='';while(n>0){n--;text=COORDINATE_ALPHABET[n%33]+text;n=Math.floor(n/33);}return text+(cell.y+1);
}
