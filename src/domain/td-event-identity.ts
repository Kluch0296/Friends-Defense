import {createHash} from 'node:crypto';

export function runOutcomeEventId(runId:string,waveId:string):string {
  return 'runout_'+createHash('sha256').update(JSON.stringify([runId,waveId])).digest('hex');
}

export function runOutcomePreparationPhaseId(eventId:string):string {
  return 'phase_'+eventId;
}
