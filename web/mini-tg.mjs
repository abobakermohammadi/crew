// Minimal Telegram Web Events bridge. Authentication data is verified on the computer.
export const CREW_BLACK = '#171717';

export function createTelegramBridge(win = globalThis.window) {
  let backHandler = null;
  let initialized = false;
  const insets = { safe_area_changed: {}, content_safe_area_changed: {} };
  const root = win?.document?.documentElement;
  const post = (eventType, eventData = {}) => {
    const message = JSON.stringify({ eventType, eventData });
    try {
      if (win?.TelegramWebviewProxy?.postEvent) win.TelegramWebviewProxy.postEvent(eventType, JSON.stringify(eventData));
      else if (win?.external?.notify) win.external.notify(message);
      else if (win?.parent && win.parent !== win) win.parent.postMessage(message, 'https://web.telegram.org');
    } catch {}
  };
  const receive = (type, data = {}) => {
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch { return; } }
    if (type === 'back_button_pressed') backHandler?.();
    if (type === 'safe_area_changed' || type === 'content_safe_area_changed') {
      for (const edge of ['top', 'bottom', 'left', 'right']) {
        const n = Number(data?.[edge]);
        if (Number.isFinite(n) && n >= 0 && n <= 500) insets[type][edge] = n;
        const total = (insets.safe_area_changed[edge] || 0) + (insets.content_safe_area_changed[edge] || 0);
        root?.style.setProperty(`--safe-${edge}`, `${total}px`);
      }
    }
  };
  return {
    available: Boolean(win),
    init() {
      if (!win || initialized) return;
      initialized = true;
      win.Telegram ||= {};
      win.Telegram.WebView ||= {};
      win.Telegram.WebView.receiveEvent = receive;
      win.TelegramGameProxy ||= {};
      win.TelegramGameProxy.receiveEvent = receive;
      win.addEventListener?.('message', (event) => {
        if (event.source !== win.parent || event.origin !== 'https://web.telegram.org') return;
        let msg = event.data;
        if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch { return; } }
        if (msg && typeof msg === 'object') receive(msg.eventType, msg.eventData);
      });
      if (root) { root.style.setProperty('--page', CREW_BLACK); root.style.backgroundColor = CREW_BLACK; }
      post('web_app_ready');
      post('web_app_expand');
      post('web_app_set_header_color', { color: CREW_BLACK });
      post('web_app_set_background_color', { color: CREW_BLACK });
      post('web_app_set_bottom_bar_color', { color: CREW_BLACK });
      post('web_app_request_safe_area');
      post('web_app_request_content_safe_area');
    },
    getInitData() {
      const hash = String(win?.location?.hash || '').replace(/^#/, '');
      // URL fragments stay in the browser; query strings reach the relay.
      return new URLSearchParams(hash).get('tgWebAppData') || '';
    },
    setBack(show, handler) { backHandler = handler || null; post('web_app_setup_back_button', { is_visible: Boolean(show) }); },
    haptic(kind = 'light') {
      const event = ['success', 'warning', 'error'].includes(kind) ? { type: 'notification', notification_type: kind }
        : kind === 'select' ? { type: 'selection_change' }
          : { type: 'impact', impact_style: kind === 'medium' ? 'medium' : 'light' };
      post('web_app_trigger_haptic_feedback', event);
    },
  };
}
