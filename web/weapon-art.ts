import {BATTLE_AXE_KIND,SPEAR_KIND} from '../src/shared/contracts.js';

export const WEAPON_ART_URL='/art/help-weapons.webp';
export const WEAPON_ART_COLUMNS=4;
export const WEAPON_ART_ROWS=5;
export const WEAPON_ART_TILE=84;

const weaponIcons=[
 'pistol','shotgun','automatic','rifle',
 'carbine','marksman','light-machinegun','sniper',
 'heavy-rifle','railgun','knife','club',
 'machete','crowbar','hatchet','saber',
 BATTLE_AXE_KIND,SPEAR_KIND,'war-hammer','halberd',
];

export function weaponTile(catalogId:string):{column:number;row:number}|null{
 const index=weaponIcons.indexOf(catalogId);
 return index<0?null:{column:index%WEAPON_ART_COLUMNS,row:Math.floor(index/WEAPON_ART_COLUMNS)};
}
