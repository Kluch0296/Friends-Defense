import {isMeleeWeapon,type MELEE_COMMAND_NAMES,type ShotAnimation,type ShotStyle,type WeaponKind} from './contracts.js';

export const SHOT_DURATION:Record<ShotStyle,number>={pistol:130,shotgun:150,rifle:180,railgun:500,machinegun:120,melee:170,sentry:120,frost:240,fire:240,spikes:240,trap:280,ballista:220,mortar:500,arc:260,plain:140};
export const MAX_SHOT_DELAY_GAME_MS=500;
/** A mortar echo lands this long after the shell it repeats; its blast animation is published when it is queued, so it may lead by this much. */
export const BLAST_ECHO_DELAY_GAME_MS=1000;
/** Duration of the visible echo burst after its impact. */
export const ECHO_BURST_GAME_MS=450;
/** Wall time by which the browser delays battlefield positions and effects. */
export const INTERPOLATION_DELAY_MS=200;
/** The game time an ordinary shot or delayed blast has finished playing. */
export const shotEndGameMs=(shot:ShotAnimation)=>shot.impactGameMs+(shot.blast?ECHO_BURST_GAME_MS:0);
const weaponStyles:Record<Exclude<WeaponKind,keyof typeof MELEE_COMMAND_NAMES>,ShotStyle>={
 pistol:'pistol',shotgun:'shotgun',automatic:'machinegun',rifle:'rifle',carbine:'rifle',
 marksman:'rifle','light-machinegun':'machinegun',sniper:'rifle','heavy-rifle':'rifle',railgun:'railgun',
};
export function weaponShotStyle(kind:WeaponKind):ShotStyle {
 return isMeleeWeapon(kind)?'melee':weaponStyles[kind];
}
