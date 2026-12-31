// This function is serialized into an isolated Chrome world. References stay there.
// Never consult field values, storage, cookies or the page's JavaScript globals.
export function inspect(request) {
  const { op, ref, value, x, y } = request;
  const forbidden = /pass(word|code)|one.?time|(?:^|[^a-z])otp(?:$|[^a-z])|secret|token|credit.?card|cc-|cvc|cvv|api.?key|verification.?code|recovery.?code|current-password|new-password/i;
  const privateField = el => forbidden.test([el.type, el.autocomplete, el.name, el.id,
    el.placeholder, el.getAttribute('aria-label')].join(' '));
  const login = /(?:^|[./_\s-])(log[-_ ]?in|sign[-_ ]?in|sign[-_ ]?up|oauth2?|auth|sso|password|verify|challenge|checkout)(?:$|[./_?#:\s-])/i;
  const origin = /^https?:$/.test(location.protocol) ? location.origin : '';
  const privateTree = root => {
    if (root.querySelector('input[type=password],input[autocomplete~=username],input[autocomplete~=one-time-code]') ||
        Array.from(root.querySelectorAll('input,textarea,[contenteditable]')).some(privateField) ||
        Array.from(root.querySelectorAll('h1,h2,form legend,[role=dialog]')).some(h => login.test(h.innerText))) return true;
    for (const frame of root.querySelectorAll('iframe,frame')) {
      if (!frame.getClientRects().length) continue;
      // A visible document we can't inspect may be an embedded login.
      if (login.test(frame.src) || login.test(frame.title) || !frame.contentDocument || privateTree(frame.contentDocument)) return true;
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot && privateTree(el.shadowRoot)) return true;
    return false;
  };
  const sensitive = (!origin && location.href !== 'about:blank') || login.test(location.hostname + location.pathname)
    || /[?&#/](?:access_token|id_token|token|code|password|secret|api[_-]?key|signature|session)=/i.test(location.pathname + location.search + location.hash)
    || login.test(document.title) || /enter your email/i.test(document.title) || privateTree(document);
  if (sensitive) return { private: true, origin };

  const secret = /(?:bearer\s+|(?:password|secret|api.?key|token|cookie|authorization)\s*[:=]\s*|[\w-]{24,})\S*/gi;
  const clean = s => String(s || '').replace(/\s+/g, ' ').replace(secret, '…')
    .replace(/https?:\/\/\S+/gi, '…').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim();
  const label = el => clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
    el.labels?.[0]?.innerText || (el.matches('input,textarea,[contenteditable]') ? '' : el.innerText));
  const box = el => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  const shown = el => el?.isConnected && el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const at = origin ? origin + location.pathname.split('/').map(p => /[\w-]{24,}|%[0-9a-f]{2}/i.test(p) ? '…' : p).join('/') : '';
  if (op === 'check') {
    // A text snapshot can redact a literal credential. Pixels cannot.
    const masked = secret.test(document.body?.innerText || '');
    return { origin, at, width: innerWidth, height: innerHeight, masked, left: globalThis.scrollX, top: globalThis.scrollY };
  }
  if (op === 'point') {
    const el = document.elementFromPoint(x, y);
    const excluded = 'input,textarea,[contenteditable],iframe,canvas,video,object,embed';
    if (!shown(el) || el.closest(excluded) || el.querySelector(excluded)) return {};
    return { text: label(el).slice(0, 500), box: box(el) };
  }
  if (op === 'scroll') {
    if (typeof scrollBy === 'function') scrollBy(0, Number(request.dy) || 400);
    return { ok: true, top: globalThis.scrollY || 0 };
  }
  // Keep the identity check in the isolated world. A changed destination
  // invalidates the original reference, including between approval and dispatch.
  const destination = el => el.closest('a[href]')?.href || el.getAttribute('formaction') && el.formAction || el.form?.action || '';
  const visibleText = el => el.matches('input,textarea,[contenteditable]') ? '' : el.innerText;
  const identity = el => JSON.stringify([label(el), visibleText(el), destination(el), el.form?.method, el.formMethod, el.type, el.name, el.id, location.href]);
  if (op === 'snapshot') {
    const refs = new Map(), rows = [];
    globalThis.crewRefs = refs;
    for (const el of document.querySelectorAll('h1,h2,h3,p,a[href],button,input,textarea,select,[role=button],[role=link]')) {
      if (!shown(el) || el.matches('input[type=hidden],input[type=file],input[type=password]')) continue;
      const key = 'e' + (refs.size + 1);
      refs.set(key, { el, identity: identity(el) });
      rows.push([key, el.localName, label(el).slice(0, 130)]);
      if (rows.length >= 90) break;
    }
    return { rows, text: clean(document.body?.innerText || '').slice(0, 4000) };
  }
  const item = globalThis.crewRefs?.get(ref);
  if (!item || !shown(item.el) || item.el.disabled || identity(item.el) !== item.identity) return {};
  const el = item.el;
  const url = destination(el);
  if (url) {
    if (!/^https?:\/\//i.test(url)) return {};
    const u = new URL(url);
    if (u.username || u.password || secret.test(decodeURIComponent(u.pathname + u.search + u.hash))
        || /(?:code|session|signature|auth|key)=/i.test(decodeURIComponent(u.search + u.hash))) return {};
  }
  if (op === 'target') {
    el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const visible = clean(visibleText(el));
    const text = [label(el), visible !== label(el) && visible].filter(Boolean).join(' · ');
    if (text.length > 2000) return {};
    return { box: box(el), text, url };
  }
  if (op === 'click' && el.matches('button,input,a[href],select,textarea,[role=button],[role=link]')) el.click();
  else if (op === 'fill' && el.matches('textarea,input[type=text],input:not([type]),input[type=search],input[type=email],input[type=number],input[type=tel],input[type=url]') && !el.readOnly && !privateField(el)) {
    el.focus();
    if (identity(el) !== item.identity || privateField(el) || !shown(el)) return {};
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else return {};
  return { ok: true };
}

export function plainText(value) {
  return typeof value === 'string' && !/(?:bearer\s+|(?:pass(?:word|code)|secret|api.?key|token|cookie|authorization)\s*[:=]|[\w-]{24,}|[\u202a-\u202e\u2066-\u2069])/i.test(value);
}

export function address(raw) {
  if (typeof raw !== 'string' || raw.length > 2048 || !raw.trim() || /[\u0000-\u001f\\]/.test(raw)) throw Error();
  const u = new URL(raw.includes('://') ? raw : 'https://' + raw);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password ||
      !plainText(decodeURIComponent(u.pathname + u.search + u.hash)) ||
      /(?:code|session|signature|auth|key)=/i.test(decodeURIComponent(u.search + u.hash))) throw Error();
  return u;
}
