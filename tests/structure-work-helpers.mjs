// cf7ba15: a hero walks to a structure before it builds, upgrades or repairs; the work timer starts on arrival. A test about the work
// itself (cost, escrow, timer, reservations) lets the hero arrive first. The walk task is converted exactly as stepMovement does on arrival
// (the carried work becomes the task, its timer starts now), so the assertions below the command see the same task as before the walk existed.
// The walk itself has its own tests (build-lines, home-city-repair, td-construction-combat 'walk' cases).
export function arrive(w,p){
 const t=p.task;
 if(!t||t.kind!=='move'||!t.work)return false;
 const end=t.route.at(-1),duration=t.work.dueGameMs-t.work.startedGameMs;
 p.position={x:end.x+.5,y:end.y+.5};
 p.task={...structuredClone(t.work),startedGameMs:w.gameMs,dueGameMs:w.gameMs+duration};
 return true;
}

// Wraps a command function (w,p,...args) so a successful command ends with the hero standing at the work site.
export const arriving=command=>(w,p,...args)=>{const result=command(w,p,...args);if(result?.ok)arrive(w,p);return result;};
