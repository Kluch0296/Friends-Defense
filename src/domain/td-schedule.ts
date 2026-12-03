import { createHash } from 'node:crypto';
import { canonicalJson } from '../shared/validation.js';

export function tdScheduleIdentity(schedule: readonly unknown[]): string {
 return 'tds_'+createHash('sha256').update(canonicalJson(schedule)).digest('hex').slice(0,24);
}
