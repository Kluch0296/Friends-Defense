import type {GameEngine} from './engine.js';
import {selectedOrigin} from './selected-origin.js';
const links=new WeakMap<GameEngine,string>();
export function bindPresentationLink(engine:GameEngine,origin:string):void {if(!selectedOrigin(origin))throw new Error('INVALID_ORIGIN');links.set(engine,origin);}
export function presentationLink(engine:GameEngine):string|null {return links.get(engine)??null;}
