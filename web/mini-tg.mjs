// Telegram WebApp SDK adapter: keeps Crew's own black theme, wires back button, safe areas, haptics.
export const CREW_BLACK = '#171717';

export function createTelegramBridge(win = globalThis.window) {
  const tg = win?.Telegram?.WebApp || null;
  let backHandler = null;
  let wiredBack = false;

  function applyTheme() {
    if (!tg) return;
    try {
      tg.setHeaderColor?.(CREW_BLACK);
      tg.setBackgroundColor?.(CREW_BLACK);
      tg.setBottomBarColor?.(CREW_BLACK);
    } catch {}
    // Keep Crew's own black regardless of Telegram's themeParams.
    const root = win?.document?.documentElement;
    if (root) {
      root.style.setProperty('--page', CREW_BLACK);
      root.style.backgroundColor = CREW_BLACK;
    }
  }

  function applySafeAreas() {
    const root = win?.document?.documentElement;
    if (!root || !tg) return;
    const inset = tg.safeAreaInset || {};
    const content = tg.contentSafeAreaInset || {};
    const top = Math.max(Number(inset.top) || 0, Number(content.top) || 0);
    const bottom = Math.max(Number(inset.bottom) || 0, Number(content.bottom) || 0);
    if (top > 0) root.style.setProperty('--safe-top', `${top}px`);
    if (bottom > 0) root.style.setProperty('--safe-bottom', `${bottom}px`);
  }

  return {
    available: Boolean(tg),
    init() {
      if (!tg) return;
      try {
        tg.ready?.();
        tg.expand?.();
      } catch {}
      applyTheme();
      applySafeAreas();
      try {
        tg.onEvent?.('themeChanged', applyTheme);
        tg.onEvent?.('safeAreaChanged', applySafeAreas);
        tg.onEvent?.('contentSafeAreaChanged', applySafeAreas);
      } catch {}
      if (!wiredBack && tg.BackButton?.onClick) {
        wiredBack = true;
        tg.BackButton.onClick(() => backHandler?.());
      }
    },
    getInitData() {
      return typeof tg?.initData === 'string' ? tg.initData : '';
    },
    setBack(show, handler) {
      backHandler = handler || null;
      if (!tg?.BackButton) return;
      try {
        if (show) tg.BackButton.show?.();
        else tg.BackButton.hide?.();
      } catch {}
    },
    haptic(kind = 'light') {
      const h = tg?.HapticFeedback;
      if (!h) return;
      try {
        if (kind === 'success' || kind === 'warning' || kind === 'error') h.notificationOccurred?.(kind);
        else if (kind === 'select') h.selectionChanged?.();
        else h.impactOccurred?.(kind === 'medium' ? 'medium' : 'light');
      } catch {}
    },
  };
}
