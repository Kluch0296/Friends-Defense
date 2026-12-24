// Shared contract between the game-event mapping (game-sounds.ts), the synthesizer (sound-engine.ts) and the volume control (sound-control.ts).
export const COMBAT_SOUNDS=[
 'shot-pistol','shot-shotgun','shot-automatic','shot-machinegun','shot-rifle','shot-heavy','shot-railgun','shot-sentry','shot-plain',
 'tower-frost','tower-fire','tower-spikes','tower-trap','tower-ballista','tower-mortar',
 'melee-blade','melee-heavy-blade','melee-blunt','melee-heavy-blunt','melee-spear',
 'enemy-hit-hero','enemy-hit-wall','enemy-hit-barricade','enemy-hit-sentry','enemy-hit-core',
 'enemy-kill','hero-wound','heal','revive','bag-drop','bag-pickup','gear-return',
] as const;
export const UI_SOUNDS=[
 'purchase','sell','equip','command-fail','build-complete','upgrade-complete','repair-complete','work-hammer','work-repair','victory','defeat',
] as const;
export type CombatSound=typeof COMBAT_SOUNDS[number];
export type UiSound=typeof UI_SOUNDS[number];
export type SoundName=CombatSound|UiSound;
export type SoundBus='combat'|'ui';
/** Revised recordings keep their filenames on the server, so the version tells browsers to fetch them again. */
export const recordingUrl=(name:string):string=>`/sounds/${name}.mp3?v=3`;
export const soundBus=(name:SoundName):SoundBus=>(UI_SOUNDS as readonly string[]).includes(name)?'ui':'combat';

export interface SoundCue {
 name:SoundName;
 /** Source of a machine-gun burst, so one weapon cannot layer its own burst. */
 sourceId?:string;
 /** Loudness multiplier, 0..1.5, default 1. */
 intensity?:number;
 /** Playback pitch multiplier (frequencies and filter cutoffs), 0.5..2, default 1. */
 pitch?:number;
 /** Stereo position −1 (left) .. 1 (right), default 0. */
 pan?:number;
 /** 0 = on screen, 1 = far off screen; the engine lowers the volume with distance. Default 0. */
 distance?:number;
}
/** Volumes are 0..1. */
export interface SoundSettings {master:number;combat:number;ui:number;alerts:number;muted:boolean}
export const DEFAULT_SOUND_SETTINGS:SoundSettings={master:0.6,combat:0.8,ui:0.8,alerts:1,muted:false};
export interface SoundEngine {
 play(cue:SoundCue):void;
 settings():SoundSettings;
 setSettings(patch:Partial<SoundSettings>):void;
 /** Creates or resumes the AudioContext; call from a user gesture. */
 unlock():void;
}
