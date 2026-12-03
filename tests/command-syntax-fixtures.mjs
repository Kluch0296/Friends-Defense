// 9.5: !летопись and !титул are parsed by the command parser (D10); the cases are appended to the talent syntax cases.
export const syntaxCases=[
 ['!старт',{type:'join'}],
 ['!купить аптечка 15',{type:'buy',catalogId:'medkit',quantity:15}],['!лечиться',{type:'self-heal-order'}],
 ['!аптечка',{type:'use-consumable',catalogId:'medkit'}],['!аптечка ID_Aa',{type:'heal',selector:'ID_Aa'}],['!рацион',{type:'use-consumable',catalogId:'medkit'}],['!улучшить',{type:'upgrade-tower'}],['!ремонт',{type:'repair'}],
 ...['мороз','огонь','пулемёт','пулемет'].map((name,i)=>['!'+name+' К13',{type:'build-tower',kind:['frost','fire','machinegun','machinegun'][i],cell:{x:11,y:12}}]),
 ...['баррикада','турель'].map((name,i)=>['!'+name+' К13',{type:'build-fort',kind:['barricade','sentry'][i],cell:{x:11,y:12}}]),
 ['!огонь Р10-Р13',{type:'build-tower',kind:'fire',cell:{x:17,y:9},toCell:{x:17,y:12}}],
 ['!баррикада К2-К24',{type:'build-fort',kind:'barricade',cell:{x:11,y:1},toCell:{x:11,y:23}}],...['выйти','помощь','статус','инвентарь','магазин','отмена','руда'].map((text,i)=>['!'+text,{type:['leave','help','status','inventory','shop','cancel','mine'][i]}]),
 ['!Е\u03081',{type:'move',cell:{x:6,y:0}}],['!Я1',{type:'move',cell:{x:32,y:0}}],['!АА1',{type:'move',cell:{x:33,y:0}}],['!АБ23',{type:'move',cell:{x:34,y:22}}],['!позиция К23',{type:'set-anchor',cell:{x:11,y:22}}],
 ...['тир','выносливость','медицина'].map((text,i)=>['!'+text,{type:'train',skill:['shooting','endurance','medicine'][i]}]),['!купить винтовка',{type:'buy',catalogId:'rifle'}],['!купить Catalog_Aa',{type:'buy',catalogId:'Catalog_Aa'}],
 ...['пистолет','дробовик','винтовка'].map((text,i)=>['!оружие '+text,{type:'equip',selector:['pistol','shotgun','rifle'][i]}]),['!оружие Item_Aa',{type:'equip',selector:'Item_Aa'}],['!экипировать Item_Bb',{type:'equip',selector:'Item_Bb'}],
 ...['мороз','огонь','пулемёт','пулемет'].map((text,i)=>['!башня '+text+' К13',{type:'build-tower',kind:['frost','fire','machinegun','machinegun'][i],cell:{x:11,y:12}}]),['!шипы К13',{type:'build-tower',kind:'spikes',cell:{x:11,y:12}}],['!ловушка К13',{type:'build-tower',kind:'trap',cell:{x:11,y:12}}],['!улучшить К13',{type:'upgrade-tower',cell:{x:11,y:12}}],
 ...['оборона','атака','медик'].map((text,i)=>['!'+text,{type:'set-role',role:['defense','attack','medic'][i]}]),...['баррикада','турель'].map((text,i)=>['!укрепление '+text+' К13',{type:'build-fort',kind:['barricade','sentry'][i],cell:{x:11,y:12}}]),['!ремонт стена',{type:'repair',target:'wall'}],['!ремонт ядро',{type:'repair',target:'core'}],['!ремонт К13',{type:'repair',target:{x:11,y:12}}],
 ...['помочь','лечить','подобрать'].flatMap((text,i)=>[['!'+text,{type:['revive','heal','pickup'][i]}],['!'+text+' ID_Aa',{type:['revive','heal','pickup'][i],selector:'ID_Aa'}],['!'+text+' К13',{type:['revive','heal','pickup'][i],selector:{x:11,y:12}}]]),['!использовать аптечка',{type:'use-consumable',catalogId:'medkit'}],['!использовать medkit',{type:'use-consumable',catalogId:'medkit'}],
 ['!таланты',{type:'talents'}],['!пересобрать',{type:'respec-talents'}],['!взять Плечом к плечу',{type:'take-talent',talent:'Плечом к плечу'}],['!летопись',{type:'chronicle'}],['!разведка',{type:'scouting'}],['!титул Новобранец',{type:'set-title',title:'Новобранец'}]
];
