// Entry point and router for the Crew Telegram Mini App.
import { el, div, row, gap } from './ui.mjs';
import { createTelegramBridge } from './mini-tg.mjs';
import { createMiniApi, makeRequestId } from './mini-api.mjs';
import {
  alfredFace,
  chatView,
  chatsView,
  computerView,
  connectorsView,
  everythingView,
  homeView,
  miniIcon,
  newChatView,
  pageStateView,
  pairingView,
  requestsView,
  roomView,
  roomsView,
  settingsView,
  strugglesView,
  usageView,
  welcomeView,
} from './mini-views.mjs';
import { createTalk, filterTopicsLocal, summarizeToolsLocal } from './welcome.mjs';

const params = new URLSearchParams(location.search);
const isDemo = params.has('demo');
const initialPage = params.get('page') || 'home';
const initialId = params.get('id') || '';
const initialTab = params.get('roomTab') || 'chat';
const forceError = params.get('error') || '';
const forceLoading = params.has('loading');

const root = document.querySelector('#app');
const toastBox = document.querySelector('#toast');
let toastTimer;

const tg = createTelegramBridge(window);
tg.init();
if (tg.getInitData?.()) document.documentElement.dataset.telegram = '1';
const api = createMiniApi({ isDemo, tg });

function toast(msg) {
  toastBox.textContent = msg;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3600);
}

let savedNew = {};
try { savedNew = JSON.parse(localStorage.getItem('crew-mini-new') || '{}'); } catch {}

const app = {
  api,
  tg,
  isDemo,
  offline: false,
  stack: [{ page: initialPage, id: initialId }],
  roomTab: initialTab,
  roomDraft: '',
  planZoom: 0.55,
  struggleDraft: '',
  recording: null,
  recorder: null,
  expandedTools: new Set(),
  reqStates: new Map(),
  drafts: new Map(),
  pages: new Map(),
  newChat: { projectId: '', noProject: false, place: 'mac', harness: 'claude', model: '', effort: '', task: '', ...savedNew, starting: false, error: '', jobLine: '' },
  expandedProjects: new Set(),
  harnesses: [],
  focusNew: false,
  saveNewChat() { const { projectId, noProject, place, harness, model, modelName, effort, task } = this.newChat; savedNew = { projectId, noProject, place, harness, model, modelName, effort, task }; try { localStorage.setItem('crew-mini-new', JSON.stringify(savedNew)); } catch {} },
  welcomeReplay: false,
  welcomeName: '',
  welcomeTalk: null,
  modal: null,
  data: {
    state: null,
    welcome: null,
    projects: null,
    projectOptions: null,
    rooms: null,
    roomDetail: null,
    chats: {},
    chief: null,
    tools: null,
    logins: null,
    machines: null,
    stats: null,
    plugins: null,
    struggles: null,
    tailscale: null,
    feed: [],
    changes: [],
    tasks: [],
    artifacts: [],
  },
  haptic: (kind) => tg.haptic(kind),
  toast,
  current() {
    return this.stack[this.stack.length - 1];
  },
  reqState(id) {
    if (!this.reqStates.has(id)) {
      this.reqStates.set(id, { seenAll: false, hidden: false, answered: false, picks: {}, own: {} });
    }
    return this.reqStates.get(id);
  },
  draftOf(id) {
    if (!this.drafts.has(id)) this.drafts.set(id, { text: '', files: [], error: '', requestId: '' });
    return this.drafts.get(id);
  },
  pageState(key) {
    if (forceLoading) return { loading: true, error: '' };
    if (forceError) return { loading: false, error: forceError };
    if (!this.pages.has(key)) this.pages.set(key, { loading: false, error: '' });
    return this.pages.get(key);
  },
  go(page, opts = {}) {
    tg.haptic('light');
    if (['home', 'alfred', 'everything'].includes(page)) {
      this.stack = [{ page, id: opts.id || '' }];
    } else {
      this.stack.push({ page, id: opts.id || '' });
    }
    if (page === 'new') this.focusNew = true;
    this.ensureLoaded(page, opts.id || '');
    this.render();
  },
  back() {
    if (this.modal) {
      this.modal = null;
      if (this.current().page === 'new') this.focusNew = true;
      this.render();
      return;
    }
    if (this.stack.length > 1) {
      this.stack.pop();
      tg.haptic('light');
      this.render();
    }
  },
  async runLoad(key, loader, assign) {
    const ps = this.pageState(key);
    ps.loading = true;
    ps.error = '';
    this.render();
    try {
      const value = await loader();
      assign(value);
      this.offline = false;
    } catch (err) {
      ps.error = err?.message || 'Could not reach your computer.';
      if (key === 'state' && this.data.state) this.offline = true;
    } finally {
      ps.loading = false;
      this.render();
    }
  },
  async loadWelcome({ replay = false } = {}) {
    this.welcomeReplay = replay;
    const ps = this.pageState('welcome');
    ps.loading = true;
    ps.error = '';
    this.render();
    try {
      let w;
      if (isDemo) {
        const res = await fetch('/mini/hello.json').catch(() => fetch('/hello.json'));
        const raw = res?.ok ? await res.json() : {};
        const demoTools = [
          { id: 'codex', name: 'Codex', installed: true, signedIn: true },
          { id: 'claude', name: 'Claude Code', installed: true, signedIn: true },
          { id: 'agy', name: 'Antigravity', installed: false, signedIn: false },
        ];
        w = {
          ...raw,
          status: 'welcome',
          name: '',
          device: 'mini',
          tools: demoTools,
          toolsSummary: summarizeToolsLocal(demoTools),
          topics: filterTopicsLocal(raw, 'mini'),
        };
      } else {
        w = await api.get(`welcome?device=mini${replay ? '&replay=1' : ''}`);
      }
      this.data.welcome = w;
      this.welcomeName = w.name || '';
      this.welcomeTalk.start(w);
    } catch (err) {
      ps.error = err?.message || 'Could not reach your computer.';
    } finally {
      ps.loading = false;
      this.render();
    }
  },
  openWelcome({ replay = true } = {}) {
    this.stack = [{ page: 'welcome', id: '' }];
    this.loadWelcome({ replay });
  },
  async submitWelcomeName(rawName) {
    const clean = String(rawName || '').trim();
    this.welcomeName = clean;
    if (clean && !isDemo) {
      await api.post('welcome', { do: 'name', name: clean, device: 'mini' }).catch(() => {});
    }
    this.welcomeTalk.submitName(clean, this.data.welcome?.toolsSummary);
  },
  async signInTool(tool) {
    try {
      if (!isDemo) await api.post('logins', { do: 'add', tool });
      toast('Finish the sign-in in your browser on your computer.');
    } catch (err) {
      toast(err.message);
    }
  },
  async finishWelcome({ skip = false, prefill = '', target = '' } = {}) {
    this.welcomeTalk.destroy();
    if (!isDemo) {
      await api.post('welcome', { do: skip ? 'skip' : 'complete', device: 'mini', ...(this.welcomeName.trim() ? { name: this.welcomeName.trim() } : {}) }).catch(() => {});
    }
    if (this.data.welcome) this.data.welcome = { ...this.data.welcome, status: 'done', seen: true };
    if (prefill) {
      this.newChat.task = prefill;
      this.go('new');
      return;
    }
    if (target) {
      this.go(target);
      return;
    }
    this.go('home');
  },
  async dismissWelcome() {
    if (this.data.welcome) this.data.welcome = { ...this.data.welcome, status: 'done', seen: true };
    this.render();
    if (!isDemo) await api.post('welcome', { do: 'dismiss', device: 'mini' }).catch(() => {});
  },
  loadState() {
    return this.runLoad(
      'state',
      async () => (isDemo ? api.demoData.state : api.get('state')),
      (v) => (this.data.state = v),
    );
  },
  loadChat(id) {
    return this.runLoad(
      `chat:${id}`,
      async () => {
        if (isDemo) return api.demoData.chat;
        const r = await api.get(`chat?agent=${encodeURIComponent(id)}&limit=80`);
        return r.messages || [];
      },
      (v) => {
        const pending = (this.data.chats[id] || []).filter((m) => m.startingMessage);
        this.data.chats[id] = [...pending.filter((m) => !v.some((item) => item.role === 'you' && item.text === m.text)), ...v];
      },
    );
  },
  loadChief() {
    return this.runLoad(
      'chief',
      async () => {
        if (isDemo) return api.demoData.chief;
        const r = await api.get('chat?agent=chief&limit=80');
        return r.messages || [];
      },
      (v) => (this.data.chief = v),
    );
  },
  loadProjects() {
    return this.runLoad(
      'projects',
      async () => (isDemo ? { projects: api.demoData.projects } : api.get('projects')),
      (v) => {
        this.data.projects = v.projects || [];
        if (!this.newChat.noProject && !this.data.projects.some((p) => p.id === this.newChat.projectId)) {
          this.newChat.projectId = this.data.projects[0]?.id || '';
          this.saveNewChat();
        }
        if (isDemo) this.data.projectOptions = api.demoData.projectOptions;
        if (this.current().page === 'new') this.loadNewOptions();
      },
    );
  },
  loadRooms() {
    return this.runLoad(
      'rooms',
      async () => (isDemo ? { rooms: api.demoData.rooms } : api.get('rooms')),
      (v) => (this.data.rooms = v.rooms || []),
    );
  },
  loadRoom(id) {
    return this.runLoad(
      `room:${id}`,
      async () => (isDemo ? api.demoData.roomDetail : api.get(`rooms/${encodeURIComponent(id)}`)),
      (v) => (this.data.roomDetail = v),
    );
  },
  loadLimits() {
    return this.runLoad(
      'limits',
      async () => {
        if (isDemo) return { tools: api.demoData.tools, logins: api.demoData.logins };
        const [limits, logins] = await Promise.all([api.get('limits'), api.get('logins').catch(() => null)]);
        return { tools: limits.tools || [], logins };
      },
      (v) => {
        this.data.tools = v.tools;
        this.data.logins = v.logins;
      },
    );
  },
  loadPlugins() {
    return this.runLoad(
      'plugins',
      async () => (isDemo ? { plugins: api.demoData.plugins } : api.get('plugins')),
      (v) => (this.data.plugins = v.plugins || []),
    );
  },
  loadStruggles() {
    return this.runLoad(
      'struggles',
      async () => (isDemo ? api.demoData.struggles : api.get('struggles')),
      (v) => (this.data.struggles = v),
    );
  },
  loadHealth() {
    return this.runLoad(
      'health',
      async () => (isDemo ? { machines: api.demoData.machines } : api.get('health')),
      (v) => (this.data.machines = v.machines || []),
    );
  },
  async loadTailscale() {
    try {
      this.data.tailscale = await api.tailscale();
    } catch (err) {
      this.data.tailscale = { ok: false, error: err?.message || 'Could not check Tailscale Serve.' };
    }
    this.render();
  },
  async loadBrief() {
    if (isDemo) {
      this.openInfoSheet('Brief me', 'Two things need a look: Fieldnotes wants to run sharing tests, and Atlas is smoothing the zoom transition.');
      return;
    }
    try {
      const r = await api.get('brief');
      this.openInfoSheet('Brief me', r.text || 'All quiet.');
    } catch (err) {
      toast(err.message);
    }
  },
  ensureLoaded(page, id) {
    if (forceLoading || forceError) return;
    if (page === 'chat' && id && !this.data.chats[id]) this.loadChat(id);
    if (page === 'alfred' && !this.data.chief) this.loadChief();
    if (page === 'new') {
      if (!this.data.projects) this.loadProjects();
      this.loadNewOptions();
    }
    if (page === 'rooms' && !this.data.rooms) this.loadRooms();
    if (page === 'room' && id && this.data.roomDetail?.room?.id !== id) this.loadRoom(id);
    if (page === 'usage' && !this.data.tools) this.loadLimits();
    if (page === 'connectors' && !this.data.plugins) this.loadPlugins();
    if (page === 'struggles' && !this.data.struggles) this.loadStruggles();
    if (page === 'computer' && !this.data.machines) this.loadHealth();
    if (page === 'settings' && api.mode !== 'relay' && !this.data.tailscale) this.loadTailscale();
    if (page === 'everything') {
      if (!this.data.machines) this.loadHealth();
      if (!this.data.tools) this.loadLimits();
      if (!this.data.rooms) this.loadRooms();
    }
  },
  async loadNewOptions() {
    if (isDemo) {
      this.harnesses = [{ id: 'claude', name: 'Claude', ready: true, models: [{ id: 'opus', name: 'Opus', effort: 'high', efforts: ['low', 'medium', 'high', 'max'] }, { id: 'sonnet', name: 'Sonnet', effort: 'medium', efforts: ['low', 'medium', 'high'] }] }, { id: 'codex', name: 'Codex', ready: true, models: [{ id: 'gpt-5.4', name: 'GPT-5.4', effort: 'high', efforts: ['low', 'medium', 'high'] }] }];
      if (!this.newChat.model) Object.assign(this.newChat, { model: 'opus', modelName: 'Opus', effort: 'high' });
      return;
    }
    const place = this.newChat.place;
    const projectId = this.newChat.projectId;
    try {
      const [h, options] = await Promise.all([api.get(`harnesses?place=${encodeURIComponent(place)}`), projectId ? api.get(`projects/options?id=${encodeURIComponent(projectId)}`) : Promise.resolve({ places: [{ place: 'mac', ok: true }] })]);
      if (place !== this.newChat.place || projectId !== this.newChat.projectId) return;
      this.harnesses = (h.harnesses || []).filter((x) => x.id !== 'api');
      this.data.projectOptions = options;
      if (!savedNew.harness && options.last) Object.assign(this.newChat, options.last);
      if (!this.harnesses.some((x) => x.id === this.newChat.harness && x.ready)) { const first = this.harnesses.find((x) => x.ready); if (first) this.newChat.harness = first.id; }
      const chosen = this.harnesses.find((x) => x.id === this.newChat.harness && x.ready);
      if (chosen?.models?.length && !chosen.models.some((model) => model.id === this.newChat.model)) {
        const model = chosen.models[0];
        this.newChat.model = model.id;
        this.newChat.modelName = model.name;
        this.newChat.effort = model.effort || model.efforts?.[0] || '';
        this.saveNewChat();
      }
      if (this.current().page === 'new') this.render();
    } catch { /* Keep the draft usable while offline. */ }
  },
  updateSendButton(agentId) {
    const b = root.querySelector(`[data-send-btn="${agentId}"]`);
    if (!b) return;
    const d = this.draftOf(agentId);
    b.disabled = !(d.text.trim() || d.files.length);
  },
  async addAttachments(agentId, fileList) {
    const d = this.draftOf(agentId);
    for (const file of Array.from(fileList || []).slice(0, 6)) {
      if (file.size > 4 * 1024 * 1024) {
        toast(`${file.name} is too large.`);
        continue;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.split(',')[1] || '';
      d.files.push({ name: file.name, type: file.type || 'application/octet-stream', data: base64 });
    }
    if (agentId === 'new') this.newChat.requestId = '';
    this.render();
  },
  async toggleVoice(agentId, isAlfred) {
    if (this.recording === agentId && this.recorder) {
      this.recorder.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const rec = new MediaRecorder(stream);
      this.recording = agentId;
      this.recorder = rec;
      tg.haptic('medium');
      rec.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        this.recording = null;
        this.recorder = null;
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        if (!blob.size) return this.render();
        if (isDemo) {
          toast('Voice note added (demo).');
          return this.render();
        }
        try {
          const r = await api.postAudio(agentId === 'new' ? 'voice' : `voice?agent=${encodeURIComponent(isAlfred ? 'chief' : agentId)}`, blob);
          if (r?.text) {
            const d = this.draftOf(agentId);
            d.text = [d.text, r.text].filter(Boolean).join(' ');
            if (agentId === 'new') { this.newChat.task = [this.newChat.task, r.text].filter(Boolean).join(' '); this.saveNewChat(); }
          }
          toast('Voice transcribed.');
        } catch (err) {
          toast(err.message);
        }
        this.render();
      };
      rec.start();
      this.render();
    } catch {
      toast('Microphone access is off in this browser.');
    }
  },
  async sendMessage(agentId, isAlfred) {
    const d = this.draftOf(agentId);
    const text = d.text.trim();
    if (!text && !d.files.length) return;
    if (text.toLowerCase() === '/tour') {
      d.text = '';
      d.files = [];
      d.requestId = '';
      this.openWelcome({ replay: true });
      return;
    }
    const requestId = d.requestId || makeRequestId();
    d.requestId = requestId;
    d.error = '';
    const list = isAlfred ? (this.data.chief ||= []) : (this.data.chats[agentId] ||= []);
    const pending = { role: 'you', text, pending: true, at: Date.now() };
    list.push(pending);
    tg.haptic('light');
    this.render();
    try {
      if (!isDemo) {
        await api.post('send', {
          agent: isAlfred ? 'chief' : agentId,
          text,
          requestId,
          ...(d.files.length ? { attachments: d.files } : {}),
        });
      }
      pending.pending = false;
      d.text = '';
      d.files = [];
      d.requestId = '';
      tg.haptic('success');
    } catch (err) {
      const idx = list.indexOf(pending);
      if (idx >= 0) list.splice(idx, 1);
      d.error = err.message;
      tg.haptic('error');
    }
    this.render();
  },
  async stopAgent(agentId) {
    tg.haptic('medium');
    try {
      if (!isDemo) await api.post('stop', { agent: agentId });
      toast('Stop requested.');
    } catch (err) {
      toast(err.message);
    }
  },
  async queueAction(agentId, qid, action) {
    tg.haptic('light');
    try {
      if (!isDemo) await api.post('queue', { agent: agentId, id: qid, do: action });
      const a = (this.data.state?.agents || []).find((x) => x.id === agentId);
      if (a?.queued) a.queued = a.queued.filter((x) => x.id !== qid);
      toast(action === 'now' ? 'Sent next.' : 'Removed from queue.');
    } catch (err) {
      toast(err.message);
    }
    this.render();
  },
  async answerRequest(req, behavior, answers) {
    const rs = this.reqState(req.id);
    rs.answered = true;
    this.render();
    try {
      if (!isDemo) {
        await api.post('answer', {
          approval: req.id,
          id: req.id,
          behavior,
          ...(req.approvalHash ? { approvalHash: req.approvalHash } : {}),
          ...(answers && Object.keys(answers).length ? { answers } : {}),
        });
      }
      if (this.data.state?.approvals) {
        this.data.state.approvals = this.data.state.approvals.filter((x) => x.id !== req.id);
      }
      toast(behavior === 'allow' ? 'Allowed.' : 'Declined.');
    } catch (err) {
      rs.answered = false;
      toast(err.message);
    }
    this.render();
  },
  async loadStats() {
    if (isDemo) return;
    try {
      this.data.stats = await api.get('stats');
      // Not while somebody types: the field would lose its place.
      if (this.stack.at(-1)?.page === 'new' && !this.newChat.task) this.render();
    } catch {
      this.statsAsked = false;
    }
  },
  async startNewChat() {
    const nc = this.newChat;
    const text = nc.task.trim();
    if (!text || nc.starting) return;
    nc.starting = true; nc.error = ''; nc.jobLine = 'Starting…';
    this.render();
    try {
      const draft = this.draftOf('new');
      const requestId = nc.requestId || (nc.requestId = makeRequestId());
      let id;
      if (isDemo) id = 'mini-new-demo';
      else {
        if (!nc.projectId && nc.place !== 'mac') throw new Error('A chat without a project starts on this computer.');
        if (draft.files.length && nc.place !== 'mac') throw new Error('Photos for a new chat are available on this Mac.');
        const paths = draft.files.length ? (await api.post('start-files', { attachments: draft.files })).paths : [];
        const task = paths.length ? `${text}\n\nAttached files (open them):\n${paths.join('\n')}` : text;
        const res = await api.post('projects/start', { id: nc.projectId, place: nc.place, harness: nc.harness, model: nc.model || undefined, effort: nc.effort || undefined, mode: 'ask', task, requestId });
        if (res.agentId) id = res.agentId;
        else if (res.job) {
          let job;
          do { job = await api.get(`jobs?id=${encodeURIComponent(res.job)}&wait=10`); } while (job.state === 'running');
          if (job.state !== 'done') { nc.requestId = ''; throw new Error(job.error || 'Could not start the chat.'); }
          id = job.agentId;
        }
        if (!id) throw new Error('The chat started, but could not be opened yet. Check your computer.');
      }
      this.data.chats[id] = [{ role: 'you', text, at: Date.now(), startingMessage: true }];
      nc.task = ''; nc.requestId = ''; draft.files = []; this.saveNewChat();
      this.go('chat', { id });
      if (!isDemo) this.loadChat(id);
    } catch (err) { nc.error = err.message; }
    finally { nc.starting = false; nc.jobLine = ''; this.render(); }
  },
  async sayInRoom(roomId) {
    const text = (this.roomDraft || '').trim();
    if (!text) return;
    try {
      if (!isDemo) await api.post(`rooms/${encodeURIComponent(roomId)}/say`, { text, requestId: makeRequestId() });
      this.data.roomDetail?.messages?.push({ from: 'owner', text, at: Date.now() });
      this.roomDraft = '';
      tg.haptic('success');
    } catch (err) {
      toast(err.message);
    }
    this.render();
  },
  async togglePlugin(p) {
    try {
      if (!isDemo) await api.post('plugins', { id: p.id, do: p.linked && !p.failed ? 'disconnect' : 'connect' });
      p.linked = !(p.linked && !p.failed);
      p.failed = false;
      toast(p.linked ? `${p.name} connected.` : `${p.name} disconnected.`);
    } catch (err) {
      toast(err.message);
    }
    this.render();
  },
  async changeStruggle(body) {
    try {
      if (isDemo) {
        const s = this.data.struggles;
        if (body.do === 'add' && body.text.trim()) {
          s.lines.push({ id: `s-${Date.now()}`, text: body.text.trim() });
          this.struggleDraft = '';
        } else if (body.do === 'remove') s.lines = s.lines.filter((l) => l.id !== body.id);
        else if (body.do === 'clear') s.lines = [];
        s.count = s.lines.length;
        s.text = s.lines.map((l) => `- ${l.text}`).join('\n');
      } else {
        this.data.struggles = await api.post('struggles', body);
        if (body.do === 'add') this.struggleDraft = '';
      }
    } catch (err) {
      toast(err.message);
    }
    this.render();
  },
  async toggleAway() {
    if (!this.data.state) return;
    const next = !this.data.state.away;
    try {
      if (!isDemo) await api.post('away', { on: next });
      this.data.state.away = next;
      tg.haptic('select');
    } catch (err) {
      toast(err.message);
    }
    this.render();
  },
  async copyText(text, msg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(msg || 'Copied.');
    } catch {
      toast('Could not copy here.');
    }
  },
  async signOut() {
    await api.signOut();
    toast('Signed out.');
    this.render();
  },
  openInfoSheet(title, text) {
    this.modal = { kind: 'info', title, text };
    this.render();
  },
  openPlanNode(node) {
    this.modal = { kind: 'planNode', node };
    this.render();
  },
  openMemorySheet() {
    this.modal = { kind: 'memory' };
    this.render();
  },
  openWorkSheet(tab, agentId) {
    this.modal = { kind: 'work', tab, agentId };
    this.render();
  },
  openUndoSheet(agentId) {
    this.modal = { kind: 'undo', agentId };
    this.render();
  },
  openModelSheet(agentId) {
    this.modal = { kind: 'model', agentId };
    this.render();
  },
  openMessageActions(agentId, message) {
    this.modal = { kind: 'message', agentId, message };
    this.render();
  },
  renderModal() {
    if (!this.modal) return null;
    const close = () => {
      this.modal = null;
      if (this.current().page === 'new') this.focusNew = true;
      this.render();
    };
    const m = this.modal;
    let body = null;
    if (['newProject', 'newPlace', 'newModel'].includes(m.kind)) {
      const nc = this.newChat;
      const choice = (label, selected, fn) => { const b = el('button', 'mini-list-row', `${label}${selected ? ' ✓' : ''}`); b.type = 'button'; b.onclick = () => { fn(); nc.requestId = ''; this.saveNewChat(); close(); }; return b; };
      if (m.kind === 'newProject') body = [el('h3', 'mini-headline', 'Project'), choice('No project', !nc.projectId, () => { nc.projectId = ''; nc.noProject = true; nc.place = 'mac'; this.loadNewOptions(); }), ...((this.data.projects || []).map((p) => choice(p.name, p.id === nc.projectId, () => { nc.projectId = p.id; nc.noProject = false; this.loadNewOptions(); })))];
      if (m.kind === 'newPlace') body = [el('h3', 'mini-headline', 'Computer'), ...((this.data.projectOptions?.places || [{ place: 'mac', ok: true }]).filter((p) => p.place !== 'cloud').map((p) => { const b = choice(p.place === 'windows' ? 'Windows PC' : 'This Mac', nc.place === p.place, () => { nc.place = p.place; this.loadNewOptions(); }); b.disabled = !p.ok; return b; }))];
      if (m.kind === 'newModel') {
        const list = this.harnesses.filter((h) => h.ready);
        const current = list.flatMap((h) => (h.models || []).map((model) => ({ h, model }))).find(({ h, model }) => h.id === nc.harness && model.id === nc.model);
        const efforts = current?.model.efforts || [];
        const slider = el('input'); slider.type = 'range'; slider.min = '0'; slider.max = String(Math.max(0, efforts.length - 1)); slider.value = String(Math.max(0, efforts.indexOf(nc.effort))); slider.setAttribute('aria-label', 'Thinking effort');
        slider.oninput = () => { nc.effort = efforts[Number(slider.value)]; nc.requestId = ''; effortLabel.textContent = nc.effort; this.saveNewChat(); };
        const effortLabel = el('span', 'mini-small', nc.effort || current?.model.effort || '');
        body = [el('h3', 'mini-headline', 'Model'), ...list.flatMap((h) => [el('div', 'mini-small', h.name), ...(h.models || []).map((model) => { const b = choice(model.name, nc.harness === h.id && nc.model === model.id, () => {}); b.onclick = () => { nc.harness = h.id; nc.model = model.id; nc.modelName = model.name; nc.requestId = ''; nc.effort = model.effort || model.efforts?.[0] || ''; this.saveNewChat(); this.render(); }; return b; })]), !list.length ? el('span', 'mini-small', 'Models are unavailable. Check your computer.') : null, efforts.length ? div('mini-stack', el('div', '', 'Thinking effort'), effortLabel, slider) : null];
      }
    } else if (m.kind === 'info') {
      body = [el('h3', 'mini-headline', m.title), el('p', 'mini-small', m.text)];
    } else if (m.kind === 'planNode') {
      const n = m.node;
      body = [
        el('span', 'mini-small', `${n.kind} · ${n.state || 'planned'}`),
        el('h3', 'mini-headline', n.title),
        n.text ? el('p', '', n.text) : null,
        el('div', 'mini-banner', el('span', '', 'Read-only in mini app. Edit or start Go on your computer.')),
      ];
    } else if (m.kind === 'memory') {
      const items = isDemo ? api.demoData.memory.items : [];
      body = [
        el('h3', 'mini-headline', 'What Alfred knows'),
        ...(items.length ? items.map((x) => div('mini-card', el('div', '', x.body))) : [el('span', 'mini-small', 'Nothing noted yet.')]),
      ];
    } else if (m.kind === 'work') {
      const list = m.tab === 'changes' ? this.data.changes : m.tab === 'tasks' ? this.data.tasks : this.data.artifacts;
      body = [
        el('h3', 'mini-headline', m.tab === 'changes' ? 'Changes' : m.tab === 'tasks' ? 'Tasks' : 'Artifacts'),
        ...(list.length
          ? list.map((x) =>
              div(
                'mini-card',
                m.tab === 'changes'
                  ? row(el('span', 'mini-grow mini-clip', x.path), el('span', 'mini-diff-add', `+${x.added}`), el('span', 'mini-diff-del', `-${x.removed}`))
                  : el('div', '', x.title || x.name),
              ),
            )
          : [el('span', 'mini-small', 'Nothing here yet.')]),
      ];
    } else if (m.kind === 'undo') {
      body = [
        el('h3', 'mini-headline', 'Undo from last turn?'),
        el('p', 'mini-small', 'Restores files changed in the latest turn back to their checkpoint.'),
        row(
          gap(),
          el('button', 'mini-pill', 'Cancel'),
          el('button', 'mini-pill warn', 'Undo'),
        ),
      ];
      const btns = body[2].querySelectorAll('button');
      btns[0].onclick = close;
      btns[1].onclick = async () => {
        try {
          if (!isDemo) await api.post('chat/undo', { agent: m.agentId });
          toast('Turn undone.');
        } catch (err) {
          toast(err.message);
        }
        close();
      };
    } else if (m.kind === 'model') {
      const a = (this.data.state?.agents || []).find((x) => x.id === m.agentId), alfred = m.agentId === 'chief';
      if (!isDemo && !m.asked) {
        m.asked = true;
        m.loading = true;
        const place = a?.where === 'pc' ? 'windows' : 'mac';
        const load = async () => {
          try {
            for (let attempt = 0; attempt < 5; attempt++) {
              const r = await api.get(`harnesses?place=${place}`);
              m.harnesses = r?.harnesses || [];
              if (!r?.looking) break;
              await new Promise((resolve) => setTimeout(resolve, 800));
            }
          } catch {
            m.error = true;
          } finally {
            m.loading = false;
            if (this.modal === m) this.render();
          }
        };
        load();
      }
      const tool = String(a?.kind === 'other' ? a?.tool || '' : a?.kind || a?.tool || '').toLowerCase();
      const all = isDemo ? this.harnesses : m.harnesses || [];
      const available = all.filter((h) => h.ready);
      const currentTool = all.find((h) => tool && (tool.includes(h.id) || String(h.name).toLowerCase().includes(tool)))?.id;
      const list = alfred || currentTool ? available : [] ;
      const now = list.flatMap((h) => (h.models || []).map((x) => ({ h, x }))).find(({ h, x }) => (!m.harness || h.id === m.harness) && (x.id === (m.model ?? a?.model) || (!m.model && x.name === (a?.modelName || a?.model))));
      const save = async (h, x, effort) => {
        try {
          const handoff = !alfred && h.id !== currentTool;
          if (handoff && !window.confirm(`Continue with ${h.name}? Crew starts a new chat with a summary of this one. Your current chat stays.`)) return;
          const result = !isDemo ? await api.post('session/config', { agent: m.agentId, ...(alfred || handoff ? { harness: h.id } : {}), ...(handoff ? { confirmHandoff: true } : {}), model: x.id, ...(effort ? { effort } : {}) }) : {};
          if (handoff) {
            if (result?.agentId) { this.modal = null; this.go('chat', { id: result.agentId }); this.loadChat(result.agentId); }
            else toast('Started a new chat. Open it from Chats.');
            return;
          }
          m.harness = h.id;
          m.model = x.id;
          m.effort = effort;
          toast(`${x.name}${effort ? ', ' + effort : ''}. From the next message on.`);
        } catch (err) {
          toast(err.message);
        }
        this.render();
      };
      const effort = m.effort || a?.effort || now?.x.effort || '';
      body = [
        el('h3', 'mini-headline', 'Model'),
        !alfred && currentTool ? el('p', 'mini-small', 'Changing tools starts a new chat with a summary.') : null,
        now?.x.efforts?.length ? div('mini-row-wrap', now.x.efforts.map((e) => { const b = el('button', e === effort ? 'mini-pill primary' : 'mini-pill', e); b.type = 'button'; b.onclick = () => save(now.h, now.x, e); return b; })) : null,
        ...list.flatMap((h) => [list.length > 1 ? el('div', 'mini-small', h.name) : null, ...(h.models || []).map((x) => { const b = el('button', 'mini-list-row', `${x.name}${now?.x === x ? ' ✓' : ''}`); b.type = 'button'; b.onclick = () => save(h, x, x.efforts?.includes(effort) ? effort : x.effort); return b; })]),
        list.length ? null : el('p', 'mini-small', m.loading ? 'Asking your computer which models it has…' : m.error ? 'Could not load models. Close this menu and try again.' : 'No models available for this session on its computer.'),
      ].filter(Boolean);
    } else if (m.kind === 'message') {
      const actions = [
        ['Copy', () => this.copyText(m.message.text || '', 'Copied.')],
        ['Edit and send again', () => { this.draftOf(m.agentId).text = m.message.text || ''; }],
        ['Try again', () => { this.draftOf(m.agentId).text = m.message.text || ''; this.sendMessage(m.agentId, m.agentId === 'chief'); }],
        ['Fork from here', () => toast('Fork requested.')],
        ['Undo from here', () => { this.modal = { kind: 'undo', agentId: m.agentId }; this.render(); return true; }],
      ];
      body = [
        el('h3', 'mini-headline', 'Message'),
        div(
          'mini-stack',
          actions.map(([label, fn]) => {
            const b = el('button', 'mini-list-row', label);
            b.onclick = () => {
              const keepOpen = fn();
              if (!keepOpen) close();
            };
            return b;
          }),
        ),
      ];
    }

    const done = el('button', 'mini-pill ghost', 'Done');
    done.onclick = close;
    const drawer = div('mini-drawer', row(gap(), done), ...(body || []));
    const backdrop = div('mini-backdrop', drawer);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) close();
    };
    return backdrop;
  },
  renderTabs() {
    const cur = this.current().page;
    if (!['home', 'alfred', 'everything'].includes(cur)) return null;
    const waiting = (this.data.state?.approvals || []).filter((a) => !this.reqState(a.id).hidden).length;
    const mk = (page, label, node, badge = 0) => {
      const b = el('button', cur === page ? 'mini-tab on' : 'mini-tab', node, el('span', '', label), badge ? el('span', 'mini-badge', String(badge)) : null);
      b.type = 'button';
      b.onclick = () => this.go(page);
      return b;
    };
    return div(
      'mini-tabs',
      mk('home', 'Home', miniIcon('home'), waiting),
      mk('alfred', 'Alfred', alfredFace(false)),
      mk('everything', 'Everything', miniIcon('grid')),
    );
  },
  render() {
    const { page, id } = this.current();
    tg.setBack(this.stack.length > 1 || Boolean(this.modal), () => this.back());

    let view;
    if (page === 'home') view = homeView(this);
    else if (page === 'chats') view = chatsView(this);
    else if (page === 'requests') view = requestsView(this);
    else if (page === 'chat') view = chatView(this, id);
    else if (page === 'alfred') view = chatView(this, 'chief', { isAlfred: true });
    else if (page === 'new') view = newChatView(this);
    else if (page === 'rooms') view = roomsView(this);
    else if (page === 'room') view = roomView(this, id);
    else if (page === 'everything') view = everythingView(this);
    else if (page === 'usage') view = usageView(this);
    else if (page === 'connectors') view = connectorsView(this);
    else if (page === 'struggles') view = strugglesView(this);
    else if (page === 'computer') view = computerView(this);
    else if (page === 'settings') view = settingsView(this);
    else if (page === 'welcome') view = welcomeView(this);
    else if (page === 'pairing') view = pairingView({ code: '482917', state: 'waiting', onRetry: () => location.reload() });
    else view = homeView(this);

    const banner = this.offline
      ? div('mini-banner warn', el('span', '', 'Offline — showing last data. Allow is off.'))
      : null;

    const oldScroll = root.querySelector('.mini-scroll, .mini-chat-scroll');
    const scrollTop = oldScroll?.scrollTop || 0;
    const oldPage = root.dataset.page;
    const active = document.activeElement;
    const keepFocus = page === 'new' && oldPage === page && active?.tagName === 'TEXTAREA' && !this.modal;
    const selection = keepFocus ? [active.selectionStart, active.selectionEnd] : null;
    root.replaceChildren(banner || '', view, this.renderTabs() || '', this.renderModal() || '');
    root.dataset.page = page;
    if (oldPage === page) { const next = root.querySelector('.mini-scroll, .mini-chat-scroll'); if (next) next.scrollTop = scrollTop; }
    if (page === 'new' && this.focusNew && !this.modal) { this.focusNew = false; root.querySelector('.mini-new-page textarea')?.focus({ preventScroll: true }); }
    if (keepFocus) { const next = root.querySelector('.mini-new-page textarea'); next?.focus({ preventScroll: true }); if (next && selection) next.setSelectionRange(...selection); }
  },
};

app.welcomeTalk = createTalk({ onChange: () => app.render() });

async function boot() {
  if (isDemo) {
    const s = api.demoData;
    app.data.state = s.state;
    app.data.projects = s.projects;
    app.data.projectOptions = s.projectOptions;
    if (!app.newChat.projectId && s.projects[0]) app.newChat.projectId = s.projects[0].id;
    app.loadNewOptions();
    app.data.rooms = s.rooms;
    app.data.roomDetail = s.roomDetail;
    app.data.chats['0'] = s.chat;
    app.data.chats['1'] = s.chat;
    app.data.chief = s.chief;
    app.data.tools = s.tools;
    app.data.logins = s.logins;
    app.data.machines = s.machines;
    app.data.stats = s.stats;
    app.data.plugins = s.plugins;
    app.data.struggles = s.struggles;
    app.data.tailscale = s.tailscale;
    app.data.feed = s.feed;
    app.data.changes = s.changes;
    app.data.tasks = s.tasks;
    app.data.artifacts = s.artifacts;
    if (params.has('welcome') || initialPage === 'welcome') {
      app.stack = [{ page: 'welcome', id: '' }];
      await app.loadWelcome({ replay: false });
      return;
    }
    app.render();
    return;
  }
  if (forceLoading || forceError) {
    app.render();
    return;
  }
  try {
    if (api.mode === 'relay') {
      api.onPairing((p) => {
        if (p.state !== 'paired') {
          root.replaceChildren(pairingView({ ...p, onRetry: () => location.reload() }));
        }
      });
    }
    await api.signIn();
    await app.loadState();
    let refreshing = false;
    setInterval(async () => {
      if (document.hidden || refreshing || !app.data.state || app.modal || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
      refreshing = true;
      try {
        const next = await api.get('state');
        if (JSON.stringify(next) !== JSON.stringify(app.data.state)) { app.data.state = next; app.offline = false; app.render(); }
        else if (app.offline) { app.offline = false; app.render(); }
        const current = app.current();
        if (current.page === 'chat' && current.id) {
          const result = await api.get(`chat?agent=${encodeURIComponent(current.id)}&limit=80`);
          const messages = result.messages || [];
          const pending = (app.data.chats[current.id] || []).filter((m) => m.startingMessage && !messages.some((item) => item.role === 'you' && item.text === m.text));
          app.data.chats[current.id] = [...pending, ...messages];
          if (app.current().page === 'chat' && app.current().id === current.id && !app.modal && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) app.render();
        }
      } catch { if (!app.offline) { app.offline = true; app.render(); } }
      finally { refreshing = false; }
    }, 15000);
    const w = await api.get('welcome?device=mini').catch(() => null);
    if (w) app.data.welcome = w;
    if (w?.status === 'welcome' && initialPage === 'home') {
      app.openWelcome({ replay: false });
      return;
    }
    app.ensureLoaded(initialPage, initialId);
    app.render();
  } catch (err) {
    const box = pageStateView({
      error: err?.message || 'Open this from your Telegram bot.',
      onRetry: () => location.reload(),
    });
    root.replaceChildren(box);
  }
}

boot();
