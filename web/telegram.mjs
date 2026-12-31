// Setup is available only on this computer. The link and QR never leave Crew except when opened by the person.
import { el, div, small, button, notice } from './ui.mjs';

export function telegram({ get, post, redraw, visible }) {
  let relayDraft = null, miniChoice = true, moreOpen = false;
  let data = null,
    error = '',
    busy = false,
    active = false,
    timer = null,
    revision = 0,
    dress = true,
    openedFather = false,
    copiedCommand = false,
    subStep = 1,
    backFromStart = false,
    lastViewKey = null;

  // Crew's own plain sentences ("Copy it again from BotFather") are what helps here.
  const safeError = (e) => (typeof e?.message === 'string' && /^[A-Z][^\n]{3,200}$/.test(e.message) && e.status !== 500 ? e.message : 'That did not work. Please try again.');

  const refresh = async () => {
    const before = revision;
    try {
      const result = await get('telegram');
      if (active && before === revision) {
        data = result;
        error = '';
        if (result?.step === 'confirm' || result?.step === 'done' || result?.step === 'hand') backFromStart = false;
      }
    } catch (e) {
      if (active && before === revision) error = safeError(e);
    }
    if (active && visible()) redraw();
  };

  const schedule = () => {
    clearTimeout(timer);
    if (!active || !visible()) return;
    timer = setTimeout(async () => {
      if (!active || !visible()) return;
      if (!busy) await refresh();
      schedule();
    }, 2000);
  };

  const open = () => {
    if (active) return;
    active = true;
    backFromStart = false;
    lastViewKey = null;
    refresh().then(schedule);
  };

  const close = () => {
    active = false;
    clearTimeout(timer);
    timer = null;
    revision++;
    lastViewKey = null;
  };

  const change = async (body) => {
    if (busy) return;
    busy = true;
    revision++;
    try {
      data = await post('telegram', body);
      error = '';
      if (['token', 'again', 'no', 'yes'].includes(body?.do)) backFromStart = false;
      if (body?.do === 'disconnect') {
        subStep = 1;
        backFromStart = false;
        openedFather = false;
        copiedCommand = false;
      }
    } catch (e) {
      error = safeError(e);
    } finally {
      busy = false;
      if (active && visible()) redraw();
    }
  };

  const external = (url) => window.open(url, '_blank', 'noopener');

  const square = (rows) => {
    const scale = 5,
      canvas = el('canvas', 'qr tgQr');
    canvas.width = canvas.height = (rows.length + 8) * scale;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = '#000';
    rows.forEach((r, y) => [...r].forEach((v, x) => v === '1' && g.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Scan to open your bot in Telegram');
    return canvas;
  };

  const NOTICE = "The app inside Telegram runs through Crew's relay. It passes on locked data and cannot read it. It can see your IP address and when you are online.";
  const miniBox = (on, change) => {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = on;
    box.onchange = () => change(box.checked);
    return el('label', 'tgCheck', box, 'The full app inside Telegram');
  };
  /** Phones that use the app inside Telegram: the six digits first, everything else quiet. */
  const miniCard = (mini) => {
    const pending = Array.isArray(mini.pending) ? mini.pending : [], phones = Array.isArray(mini.phones) ? mini.phones : [];
    const words = !mini.enabled ? '' : !mini.relayUrl ? 'It is not there yet. The chat works without it.' : mini.connected ? 'Ready. Press Open in your chat with Alfred.' : 'Connecting…';
    const address = el('input', 'tgCodeInput');
    address.type = 'url';
    address.placeholder = 'https://';
    address.setAttribute('aria-label', 'Address of your own relay');
    address.value = relayDraft ?? (mini.relayUrl || '');
    address.oninput = () => (relayDraft = address.value);
    const more = el('details', 'tgMore', el('summary', 'muted', 'Advanced'), el('p', 'muted tgPrivacy', 'Your own relay, if you host one.'),
      div('tgCodeRow', address, button('Save', () => { const relayUrl = address.value; relayDraft = null; return change({ do: 'mini', enabled: !!mini.enabled, relayUrl }); }, 'tgQuiet')));
    more.open = moreOpen;
    more.ontoggle = () => (moreOpen = more.open);
    return div('card tgCard',
      ...pending.map((p) => div('tgPair', el('p', 'tgDesc', (p.label || 'A phone') + ' wants to open Crew. Does it show the same number?'), el('p', 'tgDigits', /^\d{6}$/.test(p.code || '') ? p.code.slice(0, 3) + ' ' + p.code.slice(3) : ''),
        div('tgActions', button('Yes, the same', () => change({ do: 'pair_yes', id: p.id }), 'pill'), button('No', () => change({ do: 'pair_no', id: p.id }), 'tgQuiet')))),
      miniBox(!!mini.enabled, (enabled) => change({ do: 'mini', enabled })),
      words && el('p', 'tgDesc', words),
      el('p', 'muted tgPrivacy', mini.notice || NOTICE),
      ...phones.map((p) => div('tgCodeRow', el('span', 'grow', p.label || 'Phone'), small(p.lastSeenAt ? new Date(p.lastSeenAt).toLocaleString() : ''), button('Disconnect', () => change({ do: 'disconnect_phone', id: p.id }), 'tgQuiet'))),
      phones.length > 1 && button('Disconnect all phones', () => { if (confirm('Disconnect all phones?')) return change({ do: 'disconnect_all' }); }, 'tgBack'),
      more);
  };
  const page = () => {
    const alfredImg = el('img', 'tgAlfred');
    alfredImg.src = '/alfred-telegram.jpg';
    alfredImg.alt = 'Alfred';
    alfredImg.width = 96;
    alfredImg.height = 96;

    const privacy = el('p', 'muted tgPrivacy', 'The bot is only yours. Telegram can read what you write in this chat. Your computer has to be on.');

    const stepState = data?.step;
    const viewKey = !data
      ? error
        ? 'init-error'
        : 'loading'
      : stepState === 'hand'
        ? 'hand'
        : stepState === 'done'
          ? 'done'
          : stepState === 'confirm'
            ? 'step-4'
            : stepState === 'start' && !backFromStart
              ? 'step-3'
              : 'step-' + subStep;

    const animate = lastViewKey !== null && lastViewKey !== viewKey;
    lastViewKey = viewKey;
    const cardCls = animate ? 'card tgCard tgEnter' : 'card tgCard';

    const lead =
      !data || stepState === 'token' || (stepState === 'start' && backFromStart)
        ? 'Let’s get me into your Telegram.'
        : stepState === 'start'
          ? 'Now press Start in your bot.'
          : stepState === 'confirm'
            ? 'Is that you?'
            : 'Done. Say hi to me.';

    const hero = div('tgHero', alfredImg, div('tgHeroText', el('p', 'tgLead', lead), privacy));

    if (!data) {
      const box = error
        ? div(
            cardCls,
            el('p', 'warnText tgError', error),
            div('tgActions', button('Try again', refresh, 'pill')),
          )
        : div(cardCls, small('Loading…'));
      if (error) box.firstChild?.setAttribute('role', 'alert');
      return [div('tgPage', hero, box)];
    }

    if (stepState === 'hand') {
      return [div('tgPage', hero, div(cardCls, el('p', '', data.message || 'Connected by hand')))];
    }

    const done = stepState === 'done';
    const complete = stepState === 'start' || stepState === 'confirm' || done;
    const botLink = /^[A-Za-z0-9_]{1,32}$/.test(data.username || '') ? 'https://t.me/' + data.username : null;

    const lookText =
      data.look === 'working'
        ? 'Dressing Alfred up…'
        : data.look === 'done'
          ? '✓ Alfred is dressed'
          : data.look === 'failed'
            ? 'The picture did not work. Try again.'
            : data.look === 'own'
              ? 'Your bot keeps its own look. Make it look like Alfred?'
              : '';
    const lookNode = lookText ? el('p', data.look === 'failed' ? 'warnText tgLook' : 'muted tgLook', lookText) : null;
    if (data.look === 'failed' && lookNode) lookNode.setAttribute('role', 'alert');
    const showLookBtn = data.look === 'failed' || data.look === 'own' || data.look === 'off' || (complete && !data.look);
    const lookRetryBtn = showLookBtn
      ? button(data.look === 'failed' ? 'Try again' : 'Make it look like Alfred', () => change({ do: 'look' }), 'tgQuiet tgSmallBtn')
      : null;

    if (done) {
      const tryList = div(
        'tgTry',
        el('span', 'muted', 'Try:'),
        el('code', 'tgCmd', '/working'),
        el('code', 'tgCmd', '/brief'),
        el('code', 'tgCmd', '/usage'),
      );
      const errMsg = error || data.trouble;
      const errNode = errMsg ? el('p', 'warnText tgError', errMsg) : null;
      if (errNode) errNode.setAttribute('role', 'alert');

      const card = div(
        cardCls,
        div(
          'tgDoneTop',
          div('tgDoneWho', data.username && el('p', 'tgHandle', '@' + data.username), small('Connected')),
          botLink && button('Open Telegram', () => external(botLink), 'pill', `Open @${data.username} in Telegram`),
        ),
        tryList,
        (lookNode || lookRetryBtn) && div('tgLookRow', lookNode, lookRetryBtn),
        errNode,
      );

      const disconnectBtn = button(
        'Disconnect',
        () => {
          if (confirm('Disconnect Telegram?')) return change({ do: 'disconnect' });
        },
        'tgDisconnect',
        'Disconnect Telegram',
      );
      return [div('tgPage', hero, card, data.miniApp && miniCard(data.miniApp), div('tgBottom', disconnectBtn))];
    }

    const activeStep = stepState === 'confirm' ? 4 : stepState === 'start' && !backFromStart ? 3 : subStep;
    const names = ['Create your bot', 'Paste the code', 'Open your bot and press Start', 'Confirm it is you'];

    const countBadge = (n) => {
      const badge = el('span', 'tgCount', `${n} of 4`);
      badge.setAttribute('aria-label', `Step ${n} of 4`);
      return badge;
    };

    const finishedRow = (n, title, onBack) => {
      if (onBack) {
        return button(
          [el('span', 'tgTick', '✓'), el('span', 'tgStepLabel', title)],
          onBack,
          'tgStepRow tgDone',
          `Go back to step ${n}: ${title}`,
        );
      }
      const rowNode = div('tgStepRow tgDone', el('span', 'tgTick', '✓'), el('span', 'tgStepLabel', title));
      rowNode.setAttribute('aria-label', `Completed step ${n}: ${title}`);
      return rowNode;
    };

    const comingRow = (n, title, onGo) => {
      if (onGo) {
        return button(
          [el('span', 'tgStepNum', String(n)), el('span', 'tgStepLabel', title)],
          onGo,
          'tgStepRow tgComing tgCanGo',
          `Return to step ${n}: ${title}`,
        );
      }
      const rowNode = div('tgStepRow tgComing', el('span', 'tgStepNum', String(n)), el('span', 'tgStepLabel', title));
      rowNode.setAttribute('aria-label', `Upcoming step ${n}: ${title}`);
      return rowNode;
    };

    let activeCard;
    const errMsg = error || data.trouble;

    if (activeStep === 1) {
      activeCard = div(
        cardCls,
        div('tgCardHead', el('h4', 'tgCardTitle', names[0]), countBadge(1)),
        el('p', 'tgDesc', 'Open BotFather in Telegram and send /newbot. Pick the name Alfred and a username that ends in bot.'),
        div(
          'tgActions',
          button(
            'Open BotFather',
            () => {
              openedFather = true;
              external('https://t.me/BotFather');
              redraw();
            },
            openedFather ? 'tgQuiet on' : 'tgQuiet',
          ),
          button(
            copiedCommand ? [el('span', 'tgCopiedMark', '✓'), 'Copy /newbot'] : 'Copy /newbot',
            async () => {
              try {
                await navigator.clipboard.writeText('/newbot');
                copiedCommand = true;
                notice('Copied /newbot.');
                redraw();
              } catch {
                notice('Copy /newbot and send it to BotFather.');
              }
            },
            copiedCommand ? 'tgQuiet on' : 'tgQuiet',
            copiedCommand ? 'Copy /newbot (copied)' : 'Copy /newbot',
          ),
          button(
            'I have the code',
            () => {
              subStep = 2;
              error = '';
              redraw();
            },
            'pill',
          ),
        ),
        backFromStart &&
          stepState === 'start' &&
          div(
            'tgCardFoot',
            button(
              'Back to your bot',
              () => {
                backFromStart = false;
                error = '';
                redraw();
              },
              'tgBack',
            ),
          ),
      );
    } else if (activeStep === 2) {
      const tokenField = el('input', 'tgCodeInput');
      tokenField.type = 'password';
      tokenField.autocomplete = 'off';
      tokenField.placeholder = 'Paste code from BotFather';
      tokenField.setAttribute('aria-label', 'BotFather code');

      const submitToken = () => {
        const value = tokenField.value;
        tokenField.value = '';
        tokenField.blur();
        return change({ do: 'token', token: value, look: dress });
      };

      tokenField.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitToken();
        }
      };

      const errNode = errMsg ? el('p', 'warnText tgError', errMsg) : null;
      if (errNode) {
        errNode.id = 'tg-code-error';
        errNode.setAttribute('role', 'alert');
        tokenField.setAttribute('aria-invalid', 'true');
        tokenField.setAttribute('aria-describedby', 'tg-code-error');
      }

      const connectBtn = button('Connect', submitToken, 'pill');
      connectBtn.disabled = busy;

      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = dress;
      checkbox.onchange = () => {
        dress = checkbox.checked;
      };

      activeCard = div(
        cardCls,
        div('tgCardHead', el('h4', 'tgCardTitle', names[1]), countBadge(2)),
        el('p', 'tgDesc', 'BotFather sends you a long code. Paste it here.'),
        div('tgCodeRow', tokenField, connectBtn),
        errNode,
        el('label', 'tgCheck', checkbox, el('span', '', 'Make it look like Alfred')),
        div(
          'tgCardFoot',
          button(
            'Back',
            () => {
              subStep = 1;
              error = '';
              redraw();
            },
            'tgBack',
            'Back to step 1',
          ),
          backFromStart &&
            stepState === 'start' &&
            button(
              'Back to your bot',
              () => {
                backFromStart = false;
                error = '';
                redraw();
              },
              'tgBack',
            ),
        ),
      );
    } else if (activeStep === 3) {
      const errNode = errMsg ? el('p', 'warnText tgError', errMsg) : null;
      if (errNode) errNode.setAttribute('role', 'alert');

      const startBody = data.link
        ? div(
            'tgStart',
            data.qr && square(data.qr),
            div(
              'tgStartInfo',
              el('p', 'tgDesc', 'Scan with your phone, or open it here and press Start.'),
              div('tgActions', button('Open your bot', () => external(data.link), 'pill')),
              (lookNode || lookRetryBtn) && div('tgLookRow', lookNode, lookRetryBtn),
            ),
          )
        : div(
            'tgActions',
            small('This link expired.'),
            button('Make a new link', () => change({ do: 'again' }), 'pill'),
          );

      activeCard = div(
        cardCls,
        div('tgCardHead', el('h4', 'tgCardTitle', names[2]), countBadge(3)),
        startBody,
        errNode,
        div(
          'tgCardFoot',
          button(
            'Back',
            () => {
              backFromStart = true;
              subStep = 2;
              error = '';
              redraw();
            },
            'tgBack',
            'Back to paste the code',
          ),
        ),
      );
    } else {
      const errNode = errMsg ? el('p', 'warnText tgError', errMsg) : null;
      if (errNode) errNode.setAttribute('role', 'alert');

      const yesBtn = button('Yes', () => change({ do: 'yes', enabled: miniChoice }), 'pill', 'Yes, connect this Telegram account');
      const noBtn = button('No', () => change({ do: 'no' }), 'tgQuiet', 'No, this is not me');
      yesBtn.disabled = busy;
      noBtn.disabled = busy;

      activeCard = div(
        cardCls,
        div('tgCardHead', el('h4', 'tgCardTitle', names[3]), countBadge(4)),
        el('p', 'tgPerson', data.person || 'Someone'),
        el('p', 'tgDesc', 'Wants to connect on Telegram. Is that you?'),
        data.miniApp?.relayUrl && miniBox(miniChoice, (on) => (miniChoice = on)),
        data.miniApp?.relayUrl && el('p', 'muted tgPrivacy', data.miniApp.notice || NOTICE),
        div('tgActions', yesBtn, noBtn),
        (lookNode || lookRetryBtn) && div('tgLookRow', lookNode, lookRetryBtn),
        errNode,
        div(
          'tgCardFoot',
          button('Back', () => change({ do: 'no' }), 'tgBack', 'Back to press Start'),
        ),
      );
    }
    activeCard.setAttribute('aria-current', 'step');

    const stepNodes = [1, 2, 3, 4].map((n) => {
      if (n === activeStep) return activeCard;
      if (n < activeStep) {
        const backHandler =
          n === 1 && activeStep <= 3
            ? () => {
                if (stepState === 'start') backFromStart = true;
                subStep = 1;
                error = '';
                redraw();
              }
            : n === 2 && activeStep === 3
              ? () => {
                  backFromStart = true;
                  subStep = 2;
                  error = '';
                  redraw();
                }
              : null;
        return finishedRow(n, names[n - 1], backHandler);
      }
      const goHandler =
        n === 3 && stepState === 'start' && backFromStart
          ? () => {
              backFromStart = false;
              error = '';
              redraw();
            }
          : null;
      return comingRow(n, names[n - 1], goHandler);
    });

    return [div('tgPage', hero, div('tgSteps', ...stepNodes))];
  };

  return { page, open, close };
}
