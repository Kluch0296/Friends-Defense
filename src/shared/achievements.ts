// Epic 9 ticket 5: the achievement catalog, shared by server and web. No domain imports.
export type FeatCounter='victories'|'revives'|'revived'|'towers'|'bestWave'|'species';
export interface AchievementTier {id:string;name:string;target:number|null;title:string|null}
export interface AchievementGroup {id:string;name:string;kind:'squad'|'personal'|'migration';hidden:boolean;counter:FeatCounter|null;tiers:AchievementTier[]}
const tier=(id:string,name:string,target:number|null,title:string|null):AchievementTier=>({id,name,target,title});
const group=(id:string,name:string,kind:AchievementGroup['kind'],hidden:boolean,counter:FeatCounter|null,tiers:AchievementTier[]):AchievementGroup=>({id,name,kind,hidden,counter,tiers});
// The trophies group is special: its tiers are independent (not ordered thresholds); every tier is granted on its own event.
export const ACHIEVEMENT_GROUPS:readonly AchievementGroup[]=[
 group('first-wave','Первая волна','squad',false,null,[tier('first-wave','Первая волна',null,'Новобранец')]),
 group('five-waves','Пять волн за забег','squad',false,null,[tier('five-waves','Пять волн за забег',null,'Выживший')]),
 group('first-revive','Первая помощь','personal',false,null,[tier('first-revive','Первая помощь',null,'Санитар')]),
 group('first-gear-rescue','Первое спасение снаряжения','personal',false,null,[tier('first-gear-rescue','Первое спасение снаряжения',null,'Хранитель')]),
 group('veteran','Ветеран','squad',false,'victories',[tier('veteran-1','Ветеран I',10,null),tier('veteran-2','Ветеран II',50,null),tier('veteran-3','Ветеран III',150,'Ветеран')]),
 group('long-run','Долгий забег','squad',false,'bestWave',[tier('long-run-1','Долгий забег I',10,null),tier('long-run-2','Долгий забег II',20,null),tier('long-run-3','Долгий забег III',30,'Странник')]),
 group('savior','Спаситель','personal',false,'revives',[tier('savior-1','Спаситель I',5,null),tier('savior-2','Спаситель II',25,null),tier('savior-3','Спаситель III',100,'Ангел')]),
 group('survivor','Живучий','personal',false,'revived',[tier('survivor','Живучий',10,null)]),
 group('naturalist','Натуралист','squad',false,'species',[tier('naturalist-1','Натуралист I',15,null),tier('naturalist-2','Натуралист II',34,'Натуралист')]),
 group('builder','Строитель','personal',false,'towers',[tier('builder-1','Строитель I',50,'Строитель'),tier('builder-2','Строитель II',250,'Зодчий')]),
 group('kingslayer','Цареубийца','squad',false,null,[tier('kingslayer','Цареубийца',null,null)]),
 group('trophies','Трофеи боссов','squad',false,null,[tier('trophy-warlord','Трофей: Гракх',null,null),tier('trophy-hive-queen','Трофей: Ксиррак',null,null),tier('trophy-lich','Трофей: Вельгорн',null,null),tier('trophy-colossus','Трофей: Горн',null,null),tier('trophy-dragon','Трофей: Игнар',null,null)]),
 group('last-stand','Последний рубеж','squad',false,null,[tier('last-stand','Последний рубеж',null,null)]),
 group('clean-work','Чистая работа','squad',false,null,[tier('clean-work','Чистая работа',null,'Мастер обороны')]),
 group('loner','Одиночка','personal',true,null,[tier('loner','Одиночка',null,'Последний')]),
 group('flawless','Без царапины','personal',true,null,[tier('flawless','Без царапины',null,'Неуязвимый')]),
 group('old-guard','Старая гвардия','migration',false,null,[tier('old-guard','Старая гвардия',null,'Старая гвардия')]),
];
export const ACHIEVEMENT_IDS:readonly string[]=ACHIEVEMENT_GROUPS.flatMap(g=>g.tiers.map(t=>t.id));
export function achievementTier(id:string):{group:AchievementGroup;tier:AchievementTier;index:number}|undefined {
 for(const g of ACHIEVEMENT_GROUPS){const index=g.tiers.findIndex(t=>t.id===id);if(index>=0)return {group:g,tier:g.tiers[index]!,index};}
 return undefined;
}
export const achievementName=(id:string):string=>achievementTier(id)?.tier.name??id;
// Enemy kind -> trophy achievement id: the squad that kills the boss in its wave gets the trophy.
export const BOSS_TROPHIES:Readonly<Record<string,string>>={'boss-warlord':'trophy-warlord','boss-hive-queen':'trophy-hive-queen','boss-lich':'trophy-lich','boss-colossus':'trophy-colossus','boss-dragon':'trophy-dragon'};
