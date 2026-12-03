import type {PublicSnapshot,HullView} from '../src/shared/contracts.js';
// Wall segments of the home map (run25): the KPI counts the standing ones; its click selects the most damaged segment.
// «целы» = undamaged (hp at max); rubble and cracked segments are not counted.
export const wallsIntact=(s:PublicSnapshot):number=>s.walls.filter(w=>w.hp>0&&w.hp>=w.maxHp).length;
export const wallsLabel=(s:PublicSnapshot):string=>'Стены: целы '+wallsIntact(s)+' из '+s.walls.length;
export function worstWall(s:PublicSnapshot):HullView|undefined {let worst:HullView|undefined;for(const w of s.walls){if(w.hp>=w.maxHp)continue;if(!worst||w.hp/w.maxHp<worst.hp/worst.maxHp)worst=w;}return worst??s.walls[0];}
