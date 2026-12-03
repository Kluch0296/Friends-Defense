import type {SoundEngine, SoundSettings} from './sound-types.js';

const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z"/><path class="sound-waves" d="M16 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12"/><path class="sound-mute" d="m16 10 5 5m0-5-5 5"/></svg>';

type SliderKey = 'master' | 'combat' | 'ui' | 'alerts';

const SLIDERS: readonly {key: SliderKey; label: string}[] = [
  {key: 'master', label: 'Общая'},
  {key: 'combat', label: 'Бой'},
  {key: 'ui', label: 'Стройка и покупки'},
  {key: 'alerts', label: 'Уведомления этапов'},
];

export interface SoundControlOptions {
  /** Plays a short sample of the phase-change notification (used when its slider changes). */
  previewAlert?: () => void;
  /** Called after every settings change so other audio (phase alerts) can follow the new volumes. */
  changed?: () => void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createSoundControl(host: HTMLElement, engine: SoundEngine, options: SoundControlOptions = {}): void {
  const button = element('button');
  button.type = 'button';
  button.id = 'sound-menu';
  button.className = 'sound-menu';
  button.setAttribute('aria-label', 'Громкость игры');
  button.title = 'Громкость игры';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'sound-popover');
  button.innerHTML = ICON;
  const percent = element('span', 'sound-percent');
  button.append(percent);

  const popover = element('div', 'sound-popover');
  popover.id = 'sound-popover';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Громкость игры');
  popover.hidden = true;
  popover.append(element('p', 'sound-title', 'Звуки игры'));

  const inputs = new Map<SliderKey, HTMLInputElement>();
  const values = new Map<SliderKey, HTMLSpanElement>();
  for (const {key, label} of SLIDERS) {
    const row = element('div', 'sound-row');
    const id = `sound-${key}`;
    const name = element('label', undefined, label);
    name.htmlFor = id;
    const control = element('div', 'sound-row-control');
    const input = element('input');
    input.type = 'range';
    input.id = id;
    input.min = '0';
    input.max = '100';
    input.step = '5';
    const value = element('span', 'sound-row-value');
    control.append(input, value);
    row.append(name, control);
    popover.append(row);
    inputs.set(key, input);
    values.set(key, value);
  }

  const muteRow = element('label', 'sound-check');
  const muted = element('input');
  muted.type = 'checkbox';
  muted.id = 'sound-muted';
  muteRow.append(muted, element('span', undefined, ' Без звука'));
  muteRow.htmlFor = 'sound-muted';
  popover.append(muteRow);

  host.append(button, popover);

  const master = inputs.get('master')!;
  const combat = inputs.get('combat')!;
  const ui = inputs.get('ui')!;
  const alerts = inputs.get('alerts')!;

  function refresh(state: SoundSettings = engine.settings()) {
    const audible = !state.muted && state.master > 0;
    button.dataset.audible = String(audible);
    percent.textContent = `${Math.round(state.master * 100)}%`;
    for (const {key} of SLIDERS) {
      const input = inputs.get(key)!;
      const shown = String(Math.round(state[key] * 100));
      if (input.value !== shown) input.value = shown;
      values.get(key)!.textContent = `${shown}%`;
    }
    muted.checked = state.muted;
  }

  // The popover is position:fixed (the header's .tools clips absolute children), so it is placed under the button.
  function place() {
    if (typeof button.getBoundingClientRect !== 'function') return;
    const rect = button.getBoundingClientRect();
    const width = document.documentElement?.clientWidth || window.innerWidth;
    popover.style.top = `${rect.bottom + 6}px`;
    popover.style.right = `${Math.max(8, width - rect.right)}px`;
    popover.style.left = 'auto';
  }

  function setOpen(open: boolean, returnFocus = false) {
    popover.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) place();
    if (!open && returnFocus) button.focus();
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (!popover.hidden) place();
    });
  }

  function apply(patch: Partial<SoundSettings>) {
    engine.setSettings(patch);
    refresh();
    options.changed?.();
  }

  master.addEventListener('input', () => apply({master: Number(master.value) / 100}));
  combat.addEventListener('input', () => apply({combat: Number(combat.value) / 100}));
  ui.addEventListener('input', () => apply({ui: Number(ui.value) / 100}));
  alerts.addEventListener('input', () => apply({alerts: Number(alerts.value) / 100}));

  master.addEventListener('change', () => {
    engine.unlock();
    engine.play({name: 'shot-rifle'});
  });
  combat.addEventListener('change', () => {
    engine.unlock();
    engine.play({name: 'shot-rifle'});
  });
  ui.addEventListener('change', () => {
    engine.unlock();
    engine.play({name: 'purchase'});
  });
  alerts.addEventListener('change', () => {
    engine.unlock();
    options.previewAlert?.();
  });

  muted.addEventListener('change', () => {
    apply({muted: muted.checked});
    if (!muted.checked) {
      engine.unlock();
      engine.play({name: 'purchase'});
    }
  });

  button.addEventListener('click', () => setOpen(popover.hidden === true));
  host.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !popover.hidden) {
      event.preventDefault();
      setOpen(false, true);
    }
  });
  document.addEventListener('pointerdown', (event) => {
    if (!popover.hidden && !host.contains(event.target as Node)) setOpen(false);
  }, true);

  refresh();
}
