import type {Decision} from './commands.js';
// Nonserialized provenance is granted only at builtin return sites. A handler's
// code/message/data shape never grants generated-result ownership.
const builtin=new WeakSet<Decision>();
export function builtinDecision<T extends Decision>(decision:T):T {builtin.add(decision);return decision;}
export function isBuiltinDecision(decision:Decision):boolean {return builtin.has(decision);}
