import type {Phase} from './contracts.js';
// One set of phase names (run23 review F7): the bot (`!помощь`, refusals), the «Как играть» page, the observer's phase line,
// its command reference and the header steps all read them from here. The header steps show the first word of each title —
// the same word that gives the letter П/С/Ш/О in the bot's and the page's phase columns.
export const PHASE_TITLES:Record<Phase,string>={'preparation':'Подготовка','td-build':'Строительство TD','td-assault':'Штурм TD','hero-defense':'Оборона героев'};
export const PHASE_STEP_NAMES:Record<Phase,string>={'preparation':'Подготовка','td-build':'Строительство','td-assault':'Штурм','hero-defense':'Оборона'};
