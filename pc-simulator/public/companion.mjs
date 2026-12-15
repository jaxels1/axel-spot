import { FONTS, THEMES } from './look.mjs';
import { SOUND_PACKS } from './sound-packs.mjs';
import { builtins, expressionName, shapes } from './eye-dsl.mjs';
import { creativeExample, normalizeAnimation } from './animation-dsl.mjs';
import { base64 } from './audio.mjs';

const $ = (id) => document.getElementById(id);
const value = (id) => $(id).value;
const options = (items) => items.map(([id, label]) => new Option(label, id));
/** The checked choice of a group of radio buttons (the Wi-Fi and Assistant switches), or ''. */
const chosen = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value || '';
function choose(name, setting) { document.querySelectorAll(`input[name="${name}"]`).forEach((input) => { input.checked = input.value === setting; }); }
const providers = { demo: 'Local demo', openai: 'OpenAI', gemini: 'Google Gemini', anthropic: 'Anthropic', ollama: 'Ollama', custom: 'Custom' };

export function installCompanion({ state, api, note, log, audio, onExpression, stopVoice, toggleWake, toggleHandsFree, onTimer }) {
  const tabs = [...document.querySelectorAll('[role=tab]')];
  let editing = null, draft = builtins.neutral, editTimer, draftChanged = false;

  function selectTab(name, focus = false) {
    for (const tab of tabs) {
      const active = tab.dataset.tab === name;
      tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !active;
      if (active && focus) tab.focus();
    }
    if (name === 'connections' && state.settings && $('wifi-own') && !$('wifi-own').hidden) void findNetworks();
  }

  tabs.forEach((tab, index) => {
    tab.onclick = () => selectTab(tab.dataset.tab);
    tab.onkeydown = (event) => {
      const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1 }[event.key];
      if (next !== undefined) { event.preventDefault(); selectTab(tabs[next].dataset.tab, true); }
    };
  });

  function showConnection() {
    const name = state.settings.provider;
    $('active-provider').textContent = name === 'demo' ? 'Local demo · No key needed' :
      [providers[name], state.settings.providers[name].model || 'Select a text model', state.settings.mode === 'realtime' ? 'Realtime voice' : 'Modular voice'].join(' · ');
  }

  function showProvider(name, clear = true) {
    const p = state.settings.providers[name] || {};
    $('provider-url-row').hidden = !['ollama', 'custom'].includes(name);
    $('provider-key-row').hidden = name === 'demo'; $('model-row').hidden = name === 'demo'; $('model-choice-row').hidden = name === 'demo';
    $('api-row').hidden = name !== 'openai';
    $('realtime-row').hidden = $('voice-live-row').hidden = !['openai', 'gemini'].includes(name);
    $('clear-key').hidden = !p.hasKey;
    $('key-note').textContent = p.hasKey ? 'Key stored. Enter a replacement to change it.' : ['ollama', 'custom'].includes(name) ? 'Optional for a local endpoint.' : 'Stored on this PC.';
    $('provider-url').value = p.url || ''; $('provider-key').value = ''; $('model').value = p.model || '';
    $('openai-api').value = p.api || 'responses'; $('realtime-model').value = p.realtimeModel || ''; $('realtime-voice').value = p.voice || '';
    if (clear) {
      $('model-list').replaceChildren();
      $('model-options').replaceChildren(new Option('Test and load models', ''));
      note('', false, 'connection-result');
    }
  }

  function showSpeechFields() {
    const stt = value('stt-service'), tts = value('tts-service');
    $('stt-model-row').hidden = ['browser', 'vosk'].includes(stt);
    $('stt-key-row').hidden = ['browser', 'vosk'].includes(stt);
    $('stt-url-row').hidden = stt !== 'whisper_lan';
    $('tts-model-row').hidden = ['browser', 'off', 'piper'].includes(tts);
    $('tts-key-row').hidden = ['browser', 'off'].includes(tts);
    $('tts-url-row').hidden = !['piper', 'kokoro'].includes(tts);
    $('tts-voice-row').hidden = ['browser', 'off', 'piper'].includes(tts);
  }

  async function save(input) {
    const { settings, setup } = await api('settings', input);
    state.settings = settings; if (setup) state.setup = setup;
    stopVoice(); showConnection(); showAssistant();
  }

  async function saveConnection(clearKey = false) {
    const name = value('provider'), mode = value('mode');
    if (mode === 'realtime' && !['openai', 'gemini'].includes(name)) throw new Error('Choose OpenAI or Gemini for native realtime audio, or change the pipeline to Modular.');
    const p = { model: value('model'), url: value('provider-url'), key: value('provider-key'), api: value('openai-api'),
      realtimeModel: value('realtime-model'), voice: value('realtime-voice'), clearKey };
    await save({ provider: name, mode, ...(name === 'demo' ? {} : { providers: { [name]: p } }) });
    showProvider(name, false);
  }

  function action(button, handler, target = 'feedback') {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await handler(); } catch (error) { note(error.message, true, target); }
      finally { button.disabled = false; }
    });
  }

  function form(id, handler, target = 'feedback') {
    $(id).addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = event.submitter || $(id).querySelector('button[type=submit]');
      if (button?.disabled) return;
      if (button) button.disabled = true;
      try { await handler(); } catch (error) { note(error.message, true, target); }
      finally { if (button) button.disabled = false; }
    });
  }

  $('provider').onchange = () => showProvider(value('provider'));
  $('model-options').onchange = () => { if (value('model-options')) $('model').value = value('model-options'); };
  form('connections-form', async () => { await saveConnection(); note('Connection saved.', false, 'connection-result'); }, 'connection-result');
  action($('test-connection'), async () => {
    note('Checking connection…', false, 'connection-result');
    await saveConnection();
    const { models } = await api(`models?provider=${encodeURIComponent(value('provider'))}`);
    const sorted = [...new Set(models)].filter(Boolean).sort();
    $('model-list').replaceChildren(...sorted.map((item) => new Option(item, item)));
    $('model-options').replaceChildren(new Option('Choose a text model', ''), ...sorted.map((item) => new Option(item, item)));
    if (value('model') && sorted.includes(value('model'))) $('model-options').value = value('model');
    if (!value('model') && sorted.length) { $('model').value = sorted[0]; $('model-options').value = sorted[0]; await saveConnection(); }
    note(sorted.length ? `Connected · ${sorted.length} ${sorted.length === 1 ? 'model' : 'models'}` : 'Connected. Install or enter a model to use it.', false, 'connection-result');
  }, 'connection-result');
  action($('clear-key'), async () => { await saveConnection(true); note('Stored key removed.', false, 'connection-result'); }, 'connection-result');

  // The home server: one address; the models have defaults, so most people only enter the address.
  const saveHomeServer = () => save({ homeServer: { url: value('home-server-url'), voice: value('home-server-voice'),
    chatModel: value('home-server-chat'), speechModel: value('home-server-speech') } });
  form('home-server-form', async () => { await saveHomeServer(); note('Home server saved.', false, 'home-server-result'); }, 'home-server-result');

  // ---- Assistant: Cloud or Local (lib/setup.mjs) ------------------------------------------------------------------
  // One choice fills in thinking, hearing and voice together. Picking a side that is already set up switches at once;
  // otherwise its form asks for what is missing (a key, or the home server), then Save and test.
  const SERVICES = {
    gemini: { key: 'https://aistudio.google.com/apikey', note: 'Free from Google AI Studio.', voices: ['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Leda', 'Orus', 'Zephyr'] },
    openai: { key: 'https://platform.openai.com/api-keys', note: 'From your OpenAI account.', voices: ['marin', 'cedar', 'alloy', 'ash', 'coral', 'echo', 'sage', 'shimmer', 'verse'] },
  };
  const fill = (id, items, selected, empty) => {
    $(id).replaceChildren(...(items.length ? items : [{ id: '', label: empty }]).map((item) => new Option(item.label ? `${item.id ? `${item.id} · ` : ''}${item.label}` : item.id, item.id)));
    if (items.some((item) => item.id === selected)) $(id).value = selected;
    else { const best = items.find((item) => item.recommended); if (best) $(id).value = best.id; }
  };
  const voices = (id, list, selected) => fill(id, list.map((name) => ({ id: name, label: '' })), selected, 'Default');
  function setupNow() { return state.setup || {}; }
  function showSide(side) {
    $('cloud-setup').hidden = side !== 'cloud'; $('local-setup').hidden = side !== 'local';
  }
  function showService() {
    const service = chosen('cloud-service') || 'gemini', info = SERVICES[service];
    $('cloud-key-link').href = info.key; $('cloud-key-link').textContent = service === 'gemini' ? 'Get a free key' : 'Get a key';
    const saved = state.settings.providers[service]?.hasKey;
    $('cloud-key').placeholder = saved ? 'Saved. Paste a new one to change it.' : 'Paste your key';
    $('cloud-key-note').textContent = info.note;
    // The voices need no key to list: the choice is there before the key is.
    if (!$('cloud-voice').options.length) voices('cloud-voice', info.voices, state.settings.tts.voice);
  }
  function showAssistant() {
    const setup = setupNow(), use = state.settings?.homeServer?.use || 'cloud';
    choose('home-server-use', use === 'auto' ? '' : use);
    showSide(use === 'local' ? 'local' : 'cloud');
    choose('cloud-service', setup.service || 'gemini'); showService();
    $('local-server').value = setup.server || '';
    $('setup-banner').hidden = !setup.needed;
    const said = setup.needed ? (use === 'local' ? 'Enter the home server, or tap Find it.' : 'Pick a service and paste its key.')
      : use === 'local' ? `Local: the home server thinks (${setup.localModel}), hears and speaks. Nothing you say goes to the cloud.`
      : use === 'auto' ? 'Now: Auto, the older choice (the cloud answers, the home server speaks and is the backup). Pick Cloud or Local.'
      : setup.custom ? `Cloud: set by hand under Advanced (${state.settings.provider}).`
      : `Cloud: ${setup.service === 'openai' ? 'OpenAI' : 'Google Gemini'} (${setup.model}) thinks, hears and speaks. The home server is not used.`;
    note(said, false, 'assistant-result');
  }
  async function applySetup(input) {
    const result = await api('setup', input);
    state.settings = result.settings; state.setup = result.setup;
    stopVoice(); showConnection(); showAssistant(); fillAdvanced();
    void checkEverything();
  }
  document.querySelectorAll('input[name="home-server-use"]').forEach((input) => input.addEventListener('change', async () => {
    const side = chosen('home-server-use');
    showSide(side);
    const setup = setupNow();
    // Ready already: switch now. Cloud is ready with a saved key for the chosen service; Local with an address.
    const ready = side === 'local' ? Boolean(setup.server) : Boolean(state.settings.providers[chosen('cloud-service') || 'gemini']?.hasKey);
    if (!ready) {
      note(side === 'local' ? 'Enter the home server, or tap Find it, then Save and test.' : 'Pick a service and paste its key, then Save and test.', false, 'assistant-result');
      if (side === 'local') void findServer(true); else $('cloud-key').focus();
      return;
    }
    try { await applySetup(side === 'local' ? { assistant: 'local' } : { assistant: 'cloud', service: chosen('cloud-service') || 'gemini' }); }
    catch (error) { note(error.message, true, 'assistant-result'); }
  }));
  document.querySelectorAll('input[name="cloud-service"]').forEach((input) => input.addEventListener('change', () => {
    showService(); $('cloud-key').value = '';
    $('cloud-model').replaceChildren(new Option('Paste the key to see models', '')); $('cloud-voice').replaceChildren();
    if (state.settings.providers[chosen('cloud-service')]?.hasKey) void loadCloudModels();
  }));
  async function loadCloudModels() {
    const service = chosen('cloud-service') || 'gemini';
    note('Checking the key…', false, 'assistant-result');
    try {
      const { models, voices: list } = await api('setup/models', { assistant: 'cloud', service, key: value('cloud-key') });
      fill('cloud-model', models, state.settings.providers[service]?.model, 'No models');
      voices('cloud-voice', list, state.settings.tts.voice);
      note(`Key works. ${models.length} ${models.length === 1 ? 'model' : 'models'} to choose from.`, false, 'assistant-result');
    } catch (error) { note(error.message, true, 'assistant-result'); }
  }
  let keyTimer = 0;
  $('cloud-key').addEventListener('input', () => { clearTimeout(keyTimer); if (value('cloud-key').trim().length > 20) keyTimer = setTimeout(loadCloudModels, 500); });
  form('cloud-setup', async () => {
    note('Saving…', false, 'assistant-result');
    await applySetup({ assistant: 'cloud', service: chosen('cloud-service') || 'gemini', key: value('cloud-key'), model: value('cloud-model'), voice: value('cloud-voice') });
    $('cloud-key').value = '';
  }, 'assistant-result');

  // The home server: found on this network (lib/setup.mjs discover), then its models and voices.
  async function findServer(quiet = false) {
    if (value('local-server').trim()) { await loadLocalModels(); return; }
    note('Looking for the home server on this network (about 15 seconds)…', false, 'assistant-result');
    $('local-find').disabled = true;
    try {
      const { servers } = await api('setup/discover');
      if (!servers.length) { note('No home server answered on this network. Is it on, and on the same Wi-Fi as the Spot? You can type its address.', !quiet, 'assistant-result'); return; }
      $('local-server').value = servers[0].address;
      const parts = Object.entries(servers[0].parts).filter(([, on]) => on).map(([part]) => ({ chat: 'thinking', stt: 'hearing', tts: 'voice', search: 'search', music: 'music' })[part]);
      note(`Found ${servers[0].address}: ${parts.join(', ')}.${servers.length > 1 ? ` (${servers.length - 1} more found.)` : ''}`, false, 'assistant-result');
      await loadLocalModels(true);
    } catch (error) { note(error.message, true, 'assistant-result'); }
    finally { $('local-find').disabled = false; }
  }
  async function loadLocalModels(keepNote = false) {
    try {
      const { models, voices: list } = await api('setup/models', { assistant: 'local', server: value('local-server') });
      fill('local-model', models.map((model) => ({ ...model, label: `${model.size ? `${model.size}, ` : ''}${model.label}` })), state.settings.homeServer.chatModel, 'No models on this server');
      voices('local-voice', list, state.settings.homeServer.voice);
      if (!keepNote) note(`${models.length} ${models.length === 1 ? 'model' : 'models'} on the home server.`, false, 'assistant-result');
    } catch (error) { note(`The home server did not answer: ${error.message}`, true, 'assistant-result'); }
  }
  $('local-find').onclick = () => { $('local-server').value = ''; void findServer(); };
  $('local-server').addEventListener('change', () => { void loadLocalModels(); });
  form('local-setup', async () => {
    note('Saving…', false, 'assistant-result');
    await applySetup({ assistant: 'local', server: value('local-server'), model: value('local-model'), voice: value('local-voice') });
  }, 'assistant-result');

  // ---- Check: every part, the way a spoken question uses it (nothing is played) -------------------------------------
  const PARTS = { setup: 'Setup', internet: 'Internet', brain: 'Thinking', ears: 'Hearing', voice: 'Voice', search: 'Search', music: 'Music' };
  let checking = false;
  async function checkEverything() {
    if (checking) return; checking = true; $('check-all').disabled = true;
    $('check-list').replaceChildren(Object.assign(document.createElement('li'), { textContent: 'Testing…' }));
    try {
      const { parts } = await api('setup/check', {});
      $('check-list').replaceChildren(...Object.entries(parts).map(([part, result]) => {
        const row = document.createElement('li'), mark = document.createElement('span'), name = document.createElement('span'), what = document.createElement('span');
        row.className = result.ok ? 'ok' : 'bad'; mark.className = 'mark'; mark.textContent = result.ok ? '✓' : '✗';
        mark.setAttribute('aria-label', result.ok ? 'working' : 'not working');
        name.textContent = PARTS[part] || part; what.className = 'what';
        what.textContent = [result.note, result.ok && result.ms ? `${(result.ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(' · ') || 'Working';
        row.append(mark, name, what); return row;
      }));
    } catch (error) { $('check-list').replaceChildren(Object.assign(document.createElement('li'), { textContent: error.message })); }
    finally { checking = false; $('check-all').disabled = false; }
  }
  $('check-all').onclick = () => { void checkEverything(); };

  // ---- Report a problem: the brain writes it (lib/report.mjs), the tester reads and copies it ------------------------
  $('report-make').onclick = async () => {
    $('report-make').disabled = true; note('Writing…', false, 'report-result');
    try {
      const { text } = await api('report');
      $('report-text').value = text; $('report-text').hidden = false; $('report-copy').hidden = false; $('report-open').hidden = false;
      note('Read it through, then copy it into a new issue. Add what you did and what happened.', false, 'report-result');
    } catch (error) { note(error.message, true, 'report-result'); }
    finally { $('report-make').disabled = false; }
  };
  $('report-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('report-text').value); note('Copied.', false, 'report-result'); }
    catch { $('report-text').select(); note('Selected: copy it with your phone\'s Copy.', false, 'report-result'); }
  };

  /** The Advanced forms show the detailed settings as they are now. */
  function fillAdvanced() {
    const c = state.settings;
    $('provider').value = c.provider; $('mode').value = c.mode; showProvider(c.provider);
    for (const [id, setting] of Object.entries({ 'home-server-url': c.homeServer.url, 'home-server-voice': c.homeServer.voice, 'home-server-chat': c.homeServer.chatModel, 'home-server-speech': c.homeServer.speechModel,
      'stt-service': c.stt.service, 'stt-model': c.stt.model, 'stt-url': c.stt.url, 'tts-service': c.tts.service, 'tts-model': c.tts.model, 'tts-url': c.tts.url, 'tts-voice': c.tts.voice })) $(id).value = setting;
    showSpeechFields();
  }

  // Wi-Fi: Independent (the Spot's own Wi-Fi, picked below) or Relay (a computer on USB). Saved as soon as it is picked;
  // what is in use shows below it (showInternet, also on every change from the brain).
  function showWifiChoice() {
    const relay = state.settings?.internet?.use === 'relay';
    choose('internet-use', state.settings?.internet?.use || 'home');
    $('wifi-own').hidden = relay; $('wifi-relay').hidden = !relay;
  }
  document.querySelectorAll('input[name="internet-use"]').forEach((input) => input.addEventListener('change', async () => {
    // 'Checking' first: what is used then arrives from the brain (showInternet), possibly before save() returns.
    try {
      note('Checking the internet…', false, 'internet-result');
      await save({ internet: { use: chosen('internet-use') } });
      showWifiChoice();
      if (!$('wifi-own').hidden) void findNetworks();
    } catch (error) { note(error.message, true, 'internet-result'); }
  }));

  // The Spot's Wi-Fi networks (WifiPicker.java on the Spot, through the brain). A tap on one opens Join below the list.
  let wifiTimer = 0;
  function bars(count) {
    const box = document.createElement('span'); box.className = 'bars'; box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 4; i++) { const bar = document.createElement('i'); if (i < count) bar.className = 'on'; box.append(bar); }
    return box;
  }
  function showNetworks(data) {
    const rows = (data.networks || []).map((network) => {
      const row = document.createElement('li'), pick = document.createElement('button'), name = document.createElement('span'), tag = document.createElement('span');
      const here = network.ssid === data.current;
      pick.type = 'button'; pick.className = 'pick';
      name.className = 'name'; name.textContent = network.ssid;
      tag.className = 'tag'; tag.textContent = here ? 'Connected' : network.saved ? 'Saved' : network.secure === 'open' ? 'Open' : '';
      pick.append(bars(network.bars), name, tag);
      pick.setAttribute('aria-label', `${network.ssid}${tag.textContent ? `, ${tag.textContent}` : ''}, signal ${network.bars} of 4`);
      pick.onclick = () => openJoin(network);
      row.append(pick);
      if (network.saved) {
        const forget = document.createElement('button');
        forget.type = 'button'; forget.className = 'text-button forget'; forget.textContent = 'Forget'; forget.setAttribute('aria-label', `Forget ${network.ssid}`);
        action(forget, async () => {
          if (here && !confirm(`Forget ${network.ssid}? The Spot leaves it now, and this page loses the Spot until it joins a network again.`)) return;
          await api('wifi', { ssid: network.ssid, forget: true });
          note(`Forgot ${network.ssid}.`, false, 'wifi-result'); await findNetworks();
        }, 'wifi-result');
        row.append(forget);
      }
      return row;
    });
    $('wifi-list').replaceChildren(...rows);
  }
  async function findNetworks() {
    clearTimeout(wifiTimer);
    try {
      const data = await api('wifi');
      if (data.unavailable) { $('wifi-list').replaceChildren(); note(data.unavailable, false, 'wifi-result'); return; }
      showNetworks(data);
      if (data.needsPermission) note('Tap Allow on the Spot’s screen so it can see the Wi-Fi networks nearby, then Find networks.', false, 'wifi-result');
      else if (!data.enabled) note('The Spot’s Wi-Fi is off. Joining a network turns it on.', false, 'wifi-result');
      else note(data.current ? `The Spot is on ${data.current}.` : 'The Spot is not on a Wi-Fi network.', false, 'wifi-result');
      // A scan takes a few seconds: the list is asked for again once it is done.
      if (data.scanning) wifiTimer = setTimeout(() => { void findNetworks(); }, 4000);
    } catch (error) { note(error.message, true, 'wifi-result'); }
  }
  function openJoin(network) {
    $('wifi-join').hidden = false;
    $('wifi-ssid').value = network?.ssid || ''; $('wifi-ssid').readOnly = Boolean(network);
    $('wifi-password').value = '';
    $('wifi-password-row').hidden = network?.secure === 'open';
    $('wifi-password').placeholder = network?.saved ? 'Saved: leave empty to use it' : '';
    (network ? $('wifi-password-row').hidden ? $('wifi-join').querySelector('button[type=submit]') : $('wifi-password') : $('wifi-ssid')).focus();
  }
  action($('wifi-scan'), findNetworks, 'wifi-result');
  $('wifi-other').onclick = () => openJoin(null);
  $('wifi-cancel').onclick = () => { $('wifi-join').hidden = true; $('wifi-password').value = ''; };
  form('wifi-join', async () => {
    const ssid = value('wifi-ssid'), password = value('wifi-password');
    note(`Joining ${ssid}…`, false, 'wifi-result');
    await api('wifi', { ssid, password });
    $('wifi-password').value = ''; $('wifi-join').hidden = true;
    note(`The Spot is joining ${ssid}. If this phone is on another network, it loses the Spot now: put it on ${ssid} too and open settings from the Spot again.`, false, 'wifi-result');
    setTimeout(() => { void findNetworks(); }, 6000);
  }, 'wifi-result');
  action($('check-home-server'), async () => {
    note('Checking the home server…', false, 'home-server-result');
    await saveHomeServer();
    const { parts } = await api('home-server/check');
    const label = { chat: 'Thinking', stt: 'Hearing', tts: 'Voice', search: 'Search', music: 'Music' };
    // Search and music are optional: without search, jaxels searches through Gemini; without music, it plays none.
    const optional = { search: 'not set up (optional; Gemini searches instead)', music: 'not set up (optional; add-music.sh adds it)' };
    const lines = Object.entries(parts).map(([part, status]) => `${label[part]}: ${status.ok ? 'ready' : optional[part] || status.problem}`);
    note(lines.join(' · '), !Object.entries(parts).every(([part, status]) => status.ok || optional[part]), 'home-server-result');
  }, 'home-server-result');

  $('stt-service').onchange = $('tts-service').onchange = showSpeechFields;
  form('voice-form', async () => {
    await save({ personality: value('personality'), wakePhrase: value('wake-phrase'), language: value('language'), vad: Number(value('vad')),
      wakeWords: { words: [value('wake-word-1') || (value('wake-word-2') ? 'hey_computer' : ''), value('wake-word-2')].filter(Boolean), second: value('wake-second') || 'same' },
      popGate: $('pop-gate').checked, wakeNeedsHey: $('wake-needs-hey').checked, stopWord: $('stop-word').checked, soundPack: value('sound-pack') || 'jaxels', voiceLevel: Number(value('voice-level')) || 100, wakeSensitivity: value('wake-sensitivity'), followUp: Math.min(15, Math.max(0, Math.round(Number(value('follow-up')) || 0))),
      stt: { service: value('stt-service'), model: value('stt-model'), key: value('stt-key'), url: value('stt-url') },
      tts: { service: value('tts-service'), model: value('tts-model'), key: value('tts-key'), url: value('tts-url'), voice: value('tts-voice') },
      offline: { model: value('vosk-model'), python: value('vosk-python') },
    });
    $('stt-key').value = $('tts-key').value = '';
    note('Voice settings saved.', false, 'voice-result');
  }, 'voice-result');
  action($('wake'), toggleWake, 'voice-result');
  // The music player's look is saved as soon as it is picked; the Spot's screen changes at once (app.mjs, 'settings').
  function showPlayerSetting() { $('player-reactive').disabled = value('player-style') !== 'vinyl'; }
  $('player-style').onchange = $('player-reactive').onchange = async () => {
    showPlayerSetting();
    try {
      const { settings } = await api('settings', { player: { style: value('player-style'), reactive: $('player-reactive').checked } });
      state.settings = settings;
      note(settings.player.style === 'vinyl' ? `Vinyl player${settings.player.reactive ? ', reactive' : ''}.` : 'Default player.', false, 'player-result');
    } catch (error) { note(error.message, true, 'player-result'); }
  };
  action($('handsfree'), toggleHandsFree, 'voice-result');
  action($('speaker-test'), async () => { await audio.tone('test'); note('Played a test tone.', false, 'voice-result'); }, 'voice-result');
  action($('refresh-devices'), async () => {
    if (!navigator.mediaDevices?.enumerateDevices) throw new Error('Device selection is unavailable in this browser.');
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach((track) => track.stop());
    const devices = await navigator.mediaDevices.enumerateDevices();
    for (const [id, kind, fallback, selected] of [['microphone', 'audioinput', 'Microphone', audio.microphone], ['speaker', 'audiooutput', 'Speaker', audio.speaker]]) {
      const matches = devices.filter((device) => device.kind === kind && !['', 'default'].includes(device.deviceId));
      $(id).replaceChildren(new Option('System default', ''), ...options(matches.map((device, index) => [device.deviceId, device.label || `${fallback} ${index + 1}`])));
      if (matches.some((device) => device.deviceId === selected)) $(id).value = selected;
    }
    note('Device list updated.', false, 'voice-result');
  }, 'voice-result');
  $('microphone').onchange = () => { stopVoice(); audio.microphone = value('microphone'); localStorage.setItem('jaxels-mic', audio.microphone); };
  $('speaker').onchange = () => { void audio.setSpeaker(value('speaker')); localStorage.setItem('jaxels-speaker', audio.speaker); };
  // Your own sounds for alarms, timers and reminders, and how loud alarms and timers ring (public/ring.mjs).
  const soundRows = [...document.querySelectorAll('.sound-row')];
  function showSounds() {
    const saved = state.sounds || (state.hasAlarmSound ? ['alarm'] : []);
    for (const row of soundRows) {
      const kind = row.dataset.kind;
      row.querySelector('button').hidden = !saved.includes(kind);
      const loudness = row.querySelector('select');
      if (loudness) loudness.value = String(state.settings?.ring?.[kind] || 0);
    }
  }
  const sounded = (sounds) => { state.sounds = sounds; state.hasAlarmSound = sounds.includes('alarm'); showSounds(); };
  const names = { alarm: 'Alarm', timer: 'Timer', reminder: 'Reminder', wake: '"Heard you"', volume: 'Volume', done: '"Done listening"', announce: 'Announcement' };
  const backTo = { alarm: 'Alarms ring with the built-in tone.', wake: 'The built-in chime is back.', volume: 'The built-in volume sound is back.', done: 'No sound when it stops listening.', announce: 'Announcements start with the wake chime.' };
  for (const row of soundRows) {
    const kind = row.dataset.kind, file = row.querySelector('input[type=file]');
    file.onchange = async () => {
      const chosen = file.files[0];
      if (!chosen) return;
      try {
        if (chosen.size > 2_000_000) throw new Error('Choose a sound under 2 MB.');
        const mime = chosen.type || ({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac' }[chosen.name.split('.').at(-1)?.toLowerCase()] || '');
        const { sounds } = await api('alarm-sound', { kind, mime, data: base64(new Uint8Array(await chosen.arrayBuffer())) });
        sounded(sounds); note(`${names[kind]} sound saved.`, false, 'voice-result');
      } catch (error) { note(error.message, true, 'voice-result'); }
      finally { file.value = ''; }
    };
    action(row.querySelector('button'), async () => {
      const { sounds } = await api('alarm-sound', { kind, remove: true });
      sounded(sounds); note(backTo[kind] || `${names[kind]}s use the alarm's sound.`, false, 'voice-result');
    }, 'voice-result');
    const loudness = row.querySelector('select');
    if (loudness) loudness.onchange = async () => {
      try {
        await save({ ring: { ...state.settings.ring, [kind]: Number(loudness.value) } }); showSounds();
        note(Number(loudness.value) ? `${names[kind]}s ring at ${loudness.value}%.` : `${names[kind]}s ring at the speaker's volume.`, false, 'voice-result');
      } catch (error) { note(error.message, true, 'voice-result'); }
    };
  }

  function refreshLibrary(selection) {
    const previous = selection || value('expression-list') || 'neutral';
    $('expression-list').replaceChildren(...options(Object.keys(state.expressions).map((name) => [name, name.replaceAll('_', ' ')])));
    $('expression-list').value = Object.hasOwn(state.expressions, previous) ? previous : 'neutral';
  }

  function updateControls() {
    $('eye-controls').disabled = Boolean(draft.keyframes);
    const pose = draft.keyframes ? draft.keyframes[0].expression : draft;
    for (const side of ['left', 'right']) {
      const eye = pose[`${side}Eye`];
      for (const name of ['shape', 'color', 'height']) $(`${side}-${name}`).value = eye[name];
    }
  }

  function compactPose(spec) {
    return Object.fromEntries(['leftEye', 'rightEye'].map((side) => [side, Object.fromEntries(Object.entries(spec[side]).filter(([key, entry]) =>
      ['shape', 'color', 'rig'].includes(key) || !Object.is(entry, builtins.neutral[side][key])))]));
  }

  function compact(spec) {
    const eyes = spec.keyframes ? { keyframes: spec.keyframes.map(({ durationMs, expression }) =>
      ({ durationMs, expression: compactPose(expression) })) } : compactPose(spec);
    return { ...eyes, ...(spec.durationMs ? { durationMs: spec.durationMs } : {}), ...(spec.loop ? { loop: true } : {}),
      ...(spec.effects?.length ? { effects: spec.effects } : {}) };
  }

  function seeExpression(name, spec, saved = false) {
    clearTimeout(editTimer);
    draft = normalizeAnimation(spec); editing = name || null; draftChanged = false;
    if (name && saved) state.expressions[name] = draft;
    refreshLibrary(name); $('expression-name').value = name && !Object.hasOwn(builtins, name) ? name : '';
    $('expression-json').value = JSON.stringify(compact(draft), null, 2); updateControls();
    note(saved ? `Saved as ${name}.` : '', false, 'studio-result');
  }

  function receiveExpression(name, spec, saved) {
    if (!draftChanged) { seeExpression(name, spec, saved); return; }
    if (name && saved) { state.expressions[name] = spec; refreshLibrary(); }
  }

  $('expression-name').addEventListener('input', () => { draftChanged = true; });
  for (const side of ['left', 'right']) {
    $(`${side}-shape`).replaceChildren(...options(shapes.map((shape) => [shape, shape.replaceAll('_', ' ')])));
    for (const key of ['shape', 'color', 'height']) $(`${side}-${key}`).addEventListener('input', () => {
      if (draft.keyframes) return;
      const next = structuredClone(draft), eye = next[`${side}Eye`];
      eye[key] = key === 'height' ? Number(value(`${side}-${key}`)) : value(`${side}-${key}`);
      if (eye.shape === 'bezier_path' && !eye.path) eye.path = [['M', -.7, .7], ['Q', -.6, -.65, 0, -.7], ['Q', .7, -.6, .7, .7], ['Z']];
      draftChanged = true; draft = normalizeAnimation(next); $('expression-json').value = JSON.stringify(compact(draft), null, 2); onExpression(draft);
    });
  }
  $('expression-list').onchange = () => {
    const name = value('expression-list'); if (!state.expressions[name]) return;
    onExpression(state.expressions[name], undefined, { name }); seeExpression(name, state.expressions[name]);
  };
  const fromText = () => { clearTimeout(editTimer); draft = normalizeAnimation(JSON.parse(value('expression-json'))); updateControls(); onExpression(draft); note('Previewing on the face.', false, 'studio-result'); };
  $('expression-json').oninput = () => { draftChanged = true; clearTimeout(editTimer); editTimer = setTimeout(() => { try { fromText(); } catch (error) { note(error.message, true, 'studio-result'); } }, 220); };
  action($('preview-expression'), fromText, 'studio-result');
  action($('test-animation'), () => {
    if (!draftChanged) seeExpression(null, creativeExample);
    note('Playing a composed animation. Watch the face return to idle.', false, 'studio-result');
    onExpression(creativeExample, undefined, { onReturn: () => note('Animation finished. The face returned to its current idle or system state.', false, 'studio-result') });
  }, 'studio-result');

  const creativeToggle = $('allow-ai-custom-animations');
  function showAnimationSetting() {
    creativeToggle.checked = state.settings.allow_ai_custom_animations;
    $('suggestion').textContent = creativeToggle.checked ? 'Invent moon and star eyes' : 'Show happy eyes';
    $('animation-setting-state').textContent = creativeToggle.checked ? 'AI creative animations enabled' : 'Built-in presets only';
  }
  creativeToggle.addEventListener('change', async () => {
    creativeToggle.disabled = true;
    try { await save({ allow_ai_custom_animations: creativeToggle.checked }); }
    catch (error) { note(error.message, true, 'studio-result'); }
    finally { showAnimationSetting(); creativeToggle.disabled = false; }
  });
  action($('save-expression'), async () => {
    const result = await api('expression', { name: expressionName(value('expression-name')), spec: JSON.parse(value('expression-json')) });
    onExpression(result.spec); seeExpression(result.name, result.spec, true);
  }, 'studio-result');
  action($('remove-expression'), async () => {
    if (!editing || Object.hasOwn(builtins, editing)) throw new Error('Select a saved expression to remove.');
    await api('expression', { remove: true, name: editing }); delete state.expressions[editing];
    onExpression(builtins.neutral); seeExpression('neutral', builtins.neutral); note('Expression removed.', false, 'studio-result');
  }, 'studio-result');

  function records(id, items, label, remove, choose) {
    const entries = items.map((item) => {
      const li = document.createElement('li'), text = document.createElement(choose ? 'button' : 'span'), button = document.createElement('button');
      text.textContent = label(item);
      if (choose) { text.type = 'button'; text.className = 'text-button'; text.onclick = () => choose(item); }
      button.type = 'button'; button.className = 'secondary'; button.textContent = 'Remove'; button.setAttribute('aria-label', `Remove ${item.label || item.name}`);
      action(button, async () => { await remove(item); await refreshRecords(); }); li.append(text, button); return li;
    });
    if (!entries.length) { const row = document.createElement('li'); row.className = 'subtle'; row.textContent = id === 'timers' ? 'No scheduled items.' : 'No saved facts.'; entries.push(row); }
    $(id).replaceChildren(...entries);
  }

  function showRecords() {
    records('timers', state.alarms,
      (item) => `${item.label} · ${item.fired ? 'Done' : new Date(item.due).toLocaleString()}`,
      (item) => api('alarm', { remove: true, id: item.id }));
    records('memory', state.memory, (item) => `${item.name} · ${item.value}`, (item) => api('memory', { remove: true, name: item.name }),
      (item) => { $('memory-name').value = item.name; $('memory-value').value = item.value; $('memory-value').focus(); });
  }

  async function refreshRecords() {
    try { const data = await api('state'); state.alarms = data.alarms; state.memory = data.memory; showRecords(); onTimer(state.alarms); }
    catch (error) { log(error.message); }
  }
  form('timer-form', async () => {
    await api('alarm', { kind: 'timer', seconds: Number(value('timer-seconds')), label: value('timer-label') });
    $('timer-form').reset(); await refreshRecords();
  });
  form('memory-form', async () => {
    await api('memory', { name: value('memory-name'), value: value('memory-value') }); $('memory-form').reset(); await refreshRecords();
  });
  const searchService = $('search-service');
  $('integrations-json').addEventListener('input', () => {
    try {
      const service = JSON.parse(value('integrations-json')).search?.service;
      if (Array.from(searchService.options).some((item) => item.value === service)) searchService.value = service;
    } catch { /* Let the user finish editing. */ }
  });
  searchService.addEventListener('change', () => {
    try {
      const draft = JSON.parse(value('integrations-json'));
      draft.search = { ...draft.search, service: searchService.value };
      $('integrations-json').value = JSON.stringify(draft, null, 2);
      note('', false, 'integrations-result');
    } catch {
      searchService.value = state.settings.search.service;
      note('Finish editing the advanced settings before changing the search provider.', true, 'integrations-result');
    }
  });
  form('integrations-form', async () => {
    const { search, home, webhooks } = JSON.parse(value('integrations-json'));
    await save({ search, home, webhooks }); fillIntegrations(); note('Integrations saved.', false, 'integrations-result');
  }, 'integrations-result');
  $('clear-activity').onclick = () => $('activity-log').replaceChildren();

  function fillIntegrations() {
    const { search, home, webhooks } = state.settings;
    searchService.value = search.service;
    $('integrations-json').value = JSON.stringify({ search, home, webhooks }, null, 2);
  }

  async function load() {
    Object.assign(state, await api('state'));
    const c = state.settings;
    showInternet(state.internet);
    $('provider').value = c.provider; $('mode').value = c.mode; showProvider(c.provider); showConnection();
    const values = { 'stt-service': c.stt.service, 'stt-model': c.stt.model, 'stt-url': c.stt.url, 'tts-service': c.tts.service,
      'tts-model': c.tts.model, 'tts-url': c.tts.url, 'tts-voice': c.tts.voice, personality: c.personality, 'wake-phrase': c.wakePhrase,
      language: c.language, vad: c.vad, 'vosk-model': c.offline.model, 'vosk-python': c.offline.python,
      'home-server-url': c.homeServer.url, 'home-server-voice': c.homeServer.voice, 'home-server-chat': c.homeServer.chatModel,
      'home-server-speech': c.homeServer.speechModel };
    for (const [id, setting] of Object.entries(values)) $(id).value = setting;
    showAssistant(); showWifiChoice();
    // Not set up yet: open straight on Settings.
    if (state.setup?.needed) selectTab('connections');
    // Ready already: show its models and voices (asked quietly; a failure shows only when the person acts).
    if (state.setup?.assistant === 'local' && state.setup.server) void loadLocalModels(true).catch(() => {});
    else if (state.setup?.hasKey) void api('setup/models', { assistant: 'cloud', service: state.setup.service }).then(({ models, voices: list }) => {
      fill('cloud-model', models, state.settings.providers[state.setup.service]?.model, 'No models'); voices('cloud-voice', list, state.settings.tts.voice);
    }).catch(() => {});
    // The wake words (lib/wake-words.mjs, listed by the brain in state.wakeWords).
    for (const [id, index] of [['wake-word-1', 0], ['wake-word-2', 1]]) {
      const select = $(id);
      if (select.options.length < 2) for (const [word, about] of Object.entries(state.wakeWords || {})) select.add(new Option(about.name, word));
      select.value = c.wakeWords?.words?.[index] || '';
    }
    $('wake-second').value = c.wakeWords?.second || 'same';
    if ($('sound-pack').options.length < 2) for (const [key, about] of Object.entries(SOUND_PACKS)) $('sound-pack').add(new Option(about.name, key));
    $('sound-pack').value = c.soundPack || 'jaxels'; $('voice-level').value = c.voiceLevel || 100;
    $('pop-gate').checked = c.popGate; $('wake-needs-hey').checked = c.wakeNeedsHey; $('stop-word').checked = c.stopWord !== false; $('follow-up').value = c.followUp;
    $('wake-sensitivity').value = c.wakeSensitivity || 'normal'; showBedtime(); showWeather(); showMqtt(); showEsphome(); showMonitor(); showHome(); $('morning-briefing').checked = c.morning?.briefing !== false; showSpotify();
    $('player-style').value = c.player.style; $('player-reactive').checked = c.player.reactive; showPlayerSetting();
    showAnimationSetting(); creativeToggle.disabled = false;
    showSounds();
    audio.microphone = localStorage.getItem('jaxels-mic') || ''; audio.speaker = localStorage.getItem('jaxels-speaker') || '';
    showSpeechFields(); fillIntegrations(); seeExpression('neutral', builtins.neutral); showRecords(); onTimer(state.alarms);
  }

  // This speaker in Home Assistant over MQTT (lib/ha-mqtt.mjs). The password is typed here and never shown again.
  function showMqtt() {
    const m = state.settings?.mqtt;
    if (!m) return;
    $('mqtt-url').value = m.url || ''; $('mqtt-username').value = m.username || ''; $('mqtt-key').value = '';
    $('mqtt-key').placeholder = m.hasKey ? 'Saved' : 'Optional';
    $('mqtt-clear').hidden = !m.url;
  }
  async function mqttStatus() {
    // The connection takes a moment: ask the brain for a few seconds.
    for (let i = 0; i < 16; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const { mqtt } = await api('state');
      if (mqtt?.connected) return note('Connected. In Home Assistant: Settings, Devices, MQTT: this speaker is there.', false, 'mqtt-result');
    }
    note('Saved, but the broker does not answer yet. Check the address, the name and the password; it keeps trying.', true, 'mqtt-result');
  }
  form('mqtt-form', async () => {
    const key = value('mqtt-key');
    await save({ mqtt: { url: value('mqtt-url'), username: value('mqtt-username'), ...(key ? { key } : {}) } });
    showMqtt();
    if (!state.settings.mqtt.url) return note('Removed from Home Assistant.', false, 'mqtt-result');
    note('Connecting…', false, 'mqtt-result');
    await mqttStatus();
  }, 'mqtt-result');
  // The same speaker as an ESPHome device (lib/esphome.mjs). The key is shown, since Home Assistant asks for it.
  function showEsphome() {
    const e = state.settings?.esphome;
    if (!e) return;
    $('esphome-on').checked = e.on === true; $('esphome-key').value = e.on ? e.encryption || '' : '';
    $('esphome-copy').hidden = $('esphome-new-key').hidden = !e.on;
    const b = state.esphome?.bluetooth;
    // Only where the Spot can scan for Bluetooth LE devices (BleProxy.java says so).
    $('esphome-bluetooth').closest('label').hidden = $('esphome-bluetooth-note').hidden = !b?.able;
    $('esphome-bluetooth').checked = e.bluetooth !== false; $('esphome-bluetooth').disabled = !e.on;
    $('esphome-bluetooth-note').textContent = !e.on || e.bluetooth === false || !b
      ? `A Bluetooth proxy: thermometers, plant sensors, trackers and other Bluetooth devices in this room show up in Home Assistant${b?.connect ? ', and it can connect to up to three at a time through the Spot' : ''}. The Spot listens only while Home Assistant asks.`
      : b.problem ? b.problem
      : b.scanning ? `Listening for Home Assistant: ${b.devices === 1 ? 'one Bluetooth device' : `${b.devices} Bluetooth devices`} heard in the last minute${b.linked ? `, ${b.linked === 1 ? 'one' : b.linked} connected through the Spot` : ''}.`
      : b.listening ? 'Home Assistant listens; the Spot is starting to scan.'
      : 'On. The Spot starts listening once Home Assistant connects and asks.';
  }
  $('esphome-bluetooth').onchange = async () => { await save({ esphome: { bluetooth: $('esphome-bluetooth').checked } }); showEsphome(); };
  $('esphome-form').onsubmit = (event) => event.preventDefault();
  $('esphome-on').onchange = async () => {
    await save({ esphome: { on: $('esphome-on').checked } }); showEsphome();
    note($('esphome-on').checked ? 'On. In Home Assistant: Settings, Devices: it shows up under Discovered; give it the key below.' : 'Off. Home Assistant shows it as unavailable; delete the device there to remove it.', false, 'esphome-result');
  };
  $('esphome-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('esphome-key').value); note('Copied.', false, 'esphome-result'); }
    catch { $('esphome-key').select(); note('Select the key and copy it.', false, 'esphome-result'); }
  };
  $('esphome-new-key').onclick = async () => {
    await save({ esphome: { on: true, newKey: true } }); showEsphome();
    note('New key. Home Assistant needs it too: it will ask for it again.', false, 'esphome-result');
  };
  $('mqtt-clear').addEventListener('click', async () => {
    await save({ mqtt: { url: '', username: '', clearKey: true } }); showMqtt(); note('Removed. Home Assistant shows it as unavailable; delete the device there to remove it.', false, 'mqtt-result');
  });

  $('morning-briefing').onchange = async () => {
    try { await save({ morning: { briefing: $('morning-briefing').checked } }); } catch (error) { note(error.message, true); }
  };

  // The baby monitor: the setting, and Listen, which plays the room's sound here (16 kHz PCM streamed by the brain,
  // played with Web Audio: works over plain http, as this page only plays sound and never records).
  let monitorListening = null;
  function showMonitor() { $('monitor-on').checked = Boolean(state.settings?.monitor?.on); }
  $('monitor-on').onchange = async () => {
    try { await save({ monitor: { on: $('monitor-on').checked } }); showMonitor(); note(state.settings.monitor.on ? 'A paired phone can listen now.' : 'Baby monitor off.', false, 'monitor-result'); }
    catch (error) { note(error.message, true, 'monitor-result'); }
  };
  $('monitor-listen').onclick = async () => {
    if (monitorListening) { monitorListening.abort(); return; }
    const stop = new AbortController(); monitorListening = stop;
    $('monitor-listen').textContent = 'Stop listening';
    const context = new (window.AudioContext || window.webkitAudioContext)();
    try {
      const response = await fetch('/api/monitor/listen', { signal: stop.signal });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'The Spot did not answer.');
      note('Listening. The Spot shows that you are.', false, 'monitor-result');
      const reader = response.body.getReader();
      let at = 0, rest = new Uint8Array(0), quietSince = performance.now();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const bytes = new Uint8Array(rest.length + value.length); bytes.set(rest); bytes.set(value, rest.length);
        const usable = bytes.length - (bytes.length % 2); rest = bytes.slice(usable);
        const samples = new Int16Array(bytes.buffer.slice(0, usable));
        if (!samples.length) continue;
        const buffer = context.createBuffer(1, samples.length, 16000), channel = buffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) { channel[i] = samples[i] / 32768; sum += channel[i] * channel[i]; }
        const level = Math.min(1, Math.sqrt(sum / samples.length) * 8);
        $('monitor-level').value = level;
        if (level > .05) quietSince = performance.now();
        // A little behind, so the sound does not break up when the Wi-Fi stutters; never more than 1.5 s behind.
        const now = context.currentTime;
        if (at < now + .05 || at > now + 1.5) at = now + .4;
        const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination); source.start(at);
        at += buffer.duration;
      }
      note('The Spot stopped sending (muted, or the monitor was turned off).', false, 'monitor-result');
    } catch (error) { if (error.name !== 'AbortError') note(error.message, true, 'monitor-result'); else note('Stopped listening.', false, 'monitor-result'); }
    finally { monitorListening = null; $('monitor-listen').textContent = 'Listen'; $('monitor-level').value = 0; void context.close().catch(() => {}); }
  };

  // Weather and glances (lib/glance.mjs).
  function showWeather() {
    const w = state.settings?.weather;
    if (!w) return;
    $('weather-place').value = w.place || ''; choose('weather-units', w.units || 'auto');
    $('calendar-links').value = (state.settings.calendars?.links || []).join(String.fromCharCode(10));
    void showPhotos(); showLook(); void showCalls(); showDashboards(); void showSnapcast(); void showReplyOn();
  }
  form('weather-form', async () => {
    await save({ weather: { place: value('weather-place'), units: chosen('weather-units') || 'auto' }, calendars: { links: $('calendar-links').value.split(/\s+/).filter(Boolean) } });
    showWeather();
    const w = state.settings.weather;
    note(w.place ? `Weather for ${w.place}.` : "Weather for Home Assistant's home location.", false, 'weather-result');
  }, 'weather-result');

  // Calls (lib/sip.mjs).
  async function showCalls() {
    const c = state.settings?.calls;
    if (!c) return;
    $('calls-on').checked = c.on; $('sip-server').value = c.sip?.server || ''; $('sip-user').value = c.sip?.user || '';
    $('sip-key').placeholder = c.sip?.hasKey ? 'Saved; type to replace' : ''; $('household-key').placeholder = c.household?.hasKey ? 'Saved; type to replace' : '';
    $('call-contacts').value = (c.contacts || []).map((x) => `${x.name} = ${x.to}${x.help ? ', help' : ''}`).join(String.fromCharCode(10));
    $('calls-devices').checked = c.fromDevices !== false; $('calls-dropin').checked = c.dropIn === true;
    try { const s = await api('calls'); $('sip-status').textContent = !c.sip?.server ? 'No phone system: calls go to other Spots with Axel on the Wi-Fi.' : s.signedIn ? `Signed in to ${s.server}.` : `Not signed in${s.error ? `: ${s.error}` : ''}.`; } catch {}
  }
  form('calls-form', async () => {
    const contacts = $('call-contacts').value.split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean).map((line) => {
      const [name, rest = ''] = line.split('='), help = /,\s*help\s*$/i.test(rest);
      return { name: name.trim(), to: rest.replace(/,\s*help\s*$/i, '').trim(), help };
    });
    const sipKey = $('sip-key').value, householdKey = $('household-key').value;
    await save({ calls: { on: $('calls-on').checked, sip: { server: value('sip-server'), user: value('sip-user'), ...(sipKey ? { key: sipKey } : {}) }, contacts,
      fromDevices: $('calls-devices').checked, dropIn: $('calls-dropin').checked, ...(householdKey ? { household: { key: householdKey } } : {}) } });
    $('sip-key').value = ''; $('household-key').value = '';
    setTimeout(() => void showCalls(), 1500);
    note(state.settings.calls.on ? `Calls on, ${state.settings.calls.contacts.length} contact${state.settings.calls.contacts.length === 1 ? '' : 's'}.` : 'Calls are off.', false, 'calls-result');
  }, 'calls-result');
  $('calls-find').addEventListener('click', async () => {
    $('calls-devices-found').textContent = 'Looking…';
    try { const { devices, error } = await api('calls', { action: 'devices' }); $('calls-devices-found').textContent = error || (devices.length ? `Found: ${devices.map((d) => d.name).join(', ')}. Say “call” and the name.` : 'No other jaxels answered.'); }
    catch (error) { $('calls-devices-found').textContent = error.message; }
  });
  // The look (public/look.mjs).
  function showLook() {
    const look = state.settings?.look;
    if (!look) return;
    for (const [id, table] of [['look-theme', THEMES], ['look-font', FONTS]]) if ($(id).options.length < 2) for (const [key, about] of Object.entries(table)) $(id).add(new Option(about.name, key));
    $('look-theme').value = look.theme; $('look-font').value = look.font;
  }
  form('look-form', async () => {
    await save({ look: { theme: value('look-theme'), font: value('look-font') } });
    showLook();
    note('Saved. The Spot changes at once.', false, 'look-result');
  }, 'look-result');
  // The photo frame (lib/photos.mjs, public/photos.mjs on the Spot).
  async function showPhotos() {
    const p = state.settings?.photos;
    if (!p) return;
    $('photos-on').checked = p.on; $('photos-after').value = p.after; $('photos-every').value = p.every; $('photos-clock').checked = p.clock !== false;
    $('immich-url').value = p.immich?.url || ''; $('immich-album').value = String(p.immich?.album || '').split(String.fromCharCode(10)).join(', ');
    $('immich-key').placeholder = p.immich?.hasKey ? 'Saved; type to replace' : '';
    $('photos-home').checked = p.home?.on === true; $('photos-home-folders').value = p.home?.folders || ''; $('photos-home-skip').value = p.home?.skip || '';
    $('photos-memories').checked = p.memories !== false;
    try {
      const { counts = {}, memories = [], errors = {} } = await api('photos');
      const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
      const parts = [`${plural(counts.kept || 0, 'photo')} kept on the Spot`];
      if (p.immich?.album) parts.push(`${counts.immich || 0} from Immich${errors.immich ? ` (${errors.immich})` : ''}`);
      if (p.home?.on) parts.push(`${counts.home || 0} from Home Assistant${errors.home ? ` (${errors.home})` : ''}`);
      $('photos-count').textContent = `${parts.join(', ')}.${memories.length ? ` ${plural(memories.length, 'photo')} from today's date in earlier years.` : ''}`;
      $('photos-hidden').textContent = counts.hidden ? `Hidden from the frame: ${counts.hidden}.` : '';
      $('photos-unhide').hidden = !counts.hidden;
    } catch {}
  }
  // Home Assistant's media folders, two levels deep, to pick from.
  $('photos-home-browse').addEventListener('click', async () => {
    const pick = $('photos-home-pick');
    note('Asking Home Assistant…', false, 'photos-result');
    try {
      const top = (await api('photos/folders')).folders || [];
      const options = [];
      for (const folder of top.slice(0, 30)) {
        options.push(new Option(folder.path, folder.path));
        const inside = await api(`photos/folders?at=${encodeURIComponent(folder.path)}`).then((answer) => answer.folders || [], () => []);
        for (const child of inside.slice(0, 40)) options.push(new Option(child.path, child.path));
      }
      pick.replaceChildren(...options); pick.hidden = $('photos-home-add').hidden = !options.length;
      note(options.length ? `${options.length} folder${options.length === 1 ? '' : 's'} in Home Assistant's media.` : 'Home Assistant has no folders in its media yet.', false, 'photos-result');
    } catch (error) { note(error.message, true, 'photos-result'); }
  });
  $('photos-home-add').addEventListener('click', () => {
    const chosen = $('photos-home-pick').value, box = $('photos-home-folders');
    const lines = box.value.split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean);
    if (chosen && !lines.includes(chosen)) box.value = [...lines, chosen].join(String.fromCharCode(10));
  });
  $('photos-unhide').addEventListener('click', async () => { await api('photos', { unhide: true }); await showPhotos(); note('Every hidden photo shows again.', false, 'photos-result'); });
  form('photos-form', async () => {
    const key = $('immich-key').value.trim();
    await save({ photos: { on: $('photos-on').checked, after: Number(value('photos-after')), every: Number(value('photos-every')), clock: $('photos-clock').checked,
      memories: $('photos-memories').checked, immich: { url: value('immich-url'), album: value('immich-album'), ...(key ? { key } : {}) },
      home: { on: $('photos-home').checked, folders: $('photos-home-folders').value, skip: $('photos-home-skip').value } } });
    $('immich-key').value = '';
    await showPhotos();
    note(state.settings.photos.on ? `Photos after ${state.settings.photos.after} idle minutes.` : 'The photo frame is off.', false, 'photos-result');
  }, 'photos-result');
  // The day a photo was taken, for On this day: the camera's own date in the JPEG (Exif DateTimeOriginal), else a date in
  // its file name (IMG_20171210_…), else none. Read here, before the photo is made smaller and loses it.
  async function takenDay(file) {
    const fromName = /(?:^|\D)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?=\D|$|\d{6}(?:\D|$))/.exec(file.name || '');
    const named = fromName ? `${fromName[1]}-${fromName[2]}-${fromName[3]}` : '';
    try {
      const view = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
      if (view.getUint16(0) !== 0xffd8) return named;
      for (let at = 2; at + 4 < view.byteLength;) {
        const marker = view.getUint16(at), size = view.getUint16(at + 2);
        if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966) { // "Exif"
          const tiff = at + 10, little = view.getUint16(tiff) === 0x4949;
          const u16 = (o) => view.getUint16(tiff + o, little), u32 = (o) => view.getUint32(tiff + o, little);
          const tag = (ifd, wanted) => { const n = u16(ifd); for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === wanted) return e; } return 0; };
          const text = (entry) => { let t = ''; for (let i = 0; i < 19; i++) t += String.fromCharCode(view.getUint8(tiff + u32(entry + 8) + i)); return t; };
          const ifd0 = u32(4), sub = tag(ifd0, 0x8769), original = sub ? tag(u32(sub + 8), 0x9003) : 0, plain = tag(ifd0, 0x0132);
          const found = /^(\d{4}):(\d{2}):(\d{2})/.exec(original ? text(original) : plain ? text(plain) : '');
          if (found && found[1] !== '0000') return `${found[1]}-${found[2]}-${found[3]}`;
          return named;
        }
        if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
        at += 2 + size;
      }
    } catch {}
    return named;
  }
  // Each photo is drawn 720 pixels across (the screen is 480) as a JPEG here, so the Spot keeps a small file.
  $('photos-add').addEventListener('change', async (event) => {
    const files = [...event.target.files];
    let added = 0;
    for (const file of files) {
      try {
        const image = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const scale = Math.min(1, 720 / Math.min(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', .85));
        const data = new Uint8Array(await blob.arrayBuffer());
        let text = ''; for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768));
        await api('photos', { jpeg: btoa(text), taken: await takenDay(file) });
        added++;
        note(`Added ${added} of ${files.length}…`, false, 'photos-result');
      } catch (error) { note(`${file.name}: ${error.message}`, true, 'photos-result'); }
    }
    event.target.value = '';
    await showPhotos();
    if (added) note(`Added ${added} photo${added === 1 ? '' : 's'}.`, false, 'photos-result');
  });
  $('photos-clear').addEventListener('click', async () => {
    if (!confirm('Remove every photo kept on the Spot? Immich is not changed.')) return;
    await api('photos', { clear: true }); await showPhotos();
  });

  // Bedtime (public/bedtime.mjs on the Spot).
  function showBedtime() {
    const b = state.settings?.bedtime;
    if (!b) return;
    $('bedtime-on').checked = b.on; $('bedtime-start').value = b.start; $('bedtime-end').value = b.end;
    choose('bedtime-screen', b.screen); choose('bedtime-clock', b.clock || 'eyes'); $('bedtime-level').value = String(b.level ?? 'auto'); $('bedtime-sunrise').value = String(b.sunrise ?? 20);
  }
  form('bedtime-form', async () => {
    await save({ bedtime: { on: $('bedtime-on').checked, start: value('bedtime-start'), end: value('bedtime-end'), screen: chosen('bedtime-screen') || 'off', clock: chosen('bedtime-clock') || 'eyes', level: value('bedtime-level') || 'auto', sunrise: Number(value('bedtime-sunrise')) } });
    showBedtime();
    const b = state.settings.bedtime;
    note(b.on ? `Dark from ${b.start} until ${b.end}.` : 'Bedtime is off.', false, 'bedtime-result');
  }, 'bedtime-result');

  // The speaker (lib/spotify.mjs, lib/airplay.mjs, lib/dlna.mjs): Spotify Connect and AirPlay on or off, and the one name
  // every app shows.
  function showSpotify() {
    const sp = state.settings?.spotify;
    if (!sp) return;
    $('spotify-on').checked = sp.on !== false; $('spotify-name').value = sp.name || '';
    $('airplay-on').checked = state.settings?.airplay?.on !== false;
  }
  // Snapcast (lib/snapcast.mjs).
  async function showSnapcast() {
    const s = state.settings?.snapcast;
    if (!s) return;
    $('snapcast-on').checked = s.on; $('snapcast-server').value = s.server || '';
    if (!s.on) return;
    try {
      const now = await api('snapcast');
      $('snapcast-result').textContent = now.error || (now.connected ? `Connected to ${now.server}${now.codec ? ` (${now.codec})` : ''}${now.playing ? ', playing' : ''}.` : 'Connecting…');
    } catch {}
  }
  form('snapcast-form', async () => {
    await save({ snapcast: { on: $('snapcast-on').checked, server: value('snapcast-server') } });
    note(state.settings.snapcast.on ? 'Looking for the server…' : 'Snapcast is off.', false, 'snapcast-result');
    if (state.settings.snapcast.on) setTimeout(() => void showSnapcast(), 2500);
  }, 'snapcast-result');
  form('spotify-form', async () => {
    await save({ spotify: { on: $('spotify-on').checked, name: value('spotify-name') || 'Axel' }, airplay: { on: $('airplay-on').checked } });
    showSpotify();
    const sp = state.settings.spotify, ap = state.settings.airplay?.on !== false, here = state.spotify?.available;
    const where = [sp.on && here !== false ? 'Spotify' : '', ap ? 'AirPlay' : ''].filter(Boolean).join(' and ');
    note(where ? `“${sp.name}” is in ${where}’s speaker list now.` : 'Spotify and AirPlay are off.', false, 'spotify-result');
  }, 'spotify-result');

  // Home Assistant: its address (Find it looks on this network) and a long-lived token, then a test that counts what
  // it has. The token is typed here by you and never shown again.
  function showHome() {
    const h = state.settings?.home;
    if (!h) return;
    $('home-url').value = h.url || '';
    $('home-key').value = '';
    $('home-key').placeholder = h.hasKey ? 'Saved. Paste a new one to change it' : 'Paste a token';
  }
  const homeSummary = (t) => {
    const parts = [['lights', t.lights], ['switches', t.switches], ['locks', t.locks], ['thermostats', t.climate], ['cameras', t.cameras]]
      .filter(([, n]) => n).map(([what, n]) => `${n} ${n === 1 ? what.replace(/es$|s$/, '') : what}`);
    return `Connected to ${t.name}${t.version ? ` (Home Assistant ${t.version})` : ''}: ${parts.length ? parts.join(', ') : `${t.entities} entities`}.`;
  };
  // Dashboards on the round screen (lib/dashboard.mjs).
  function showDashboards() { $('dashboard-list').value = (state.settings?.dashboards || []).map((d) => `${d.name} = ${d.path}`).join(String.fromCharCode(10)); }
  form('dashboards-form', async () => {
    const dashboards = $('dashboard-list').value.split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean)
      .map((line) => { const [name, path = ''] = line.split('='); return { name: name.trim(), path: path.trim() }; });
    await save({ dashboards });
    showDashboards();
    const kept = state.settings.dashboards.length;
    note(kept === dashboards.length ? `${kept} dashboard${kept === 1 ? '' : 's'} saved.` : `${kept} of ${dashboards.length} saved; a line needs a name, “=” and an address part like energy or dashboard-kitchen/0.`, kept !== dashboards.length, 'dashboards-result');
  }, 'dashboards-result');
  // Replies on another speaker: Home Assistant's media players, from GET /api/reply-on.
  async function showReplyOn() {
    const select = $('reply-on'), chosen = state.settings?.replyOn || '';
    const players = await api('reply-on').then((answer) => answer.players || []).catch(() => []);
    if (chosen && !players.some((p) => p.id === chosen)) players.push({ id: chosen, name: chosen });
    select.replaceChildren(new Option('This Spot', ''), ...players.map((p) => new Option(p.name, p.id)));
    select.value = chosen;
  }
  form('reply-on-form', async () => {
    await save({ replyOn: $('reply-on').value });
    await showReplyOn();
    note(state.settings.replyOn ? `Answers go to ${$('reply-on').selectedOptions[0]?.text}.` : 'Answers are said here.', false, 'reply-on-result');
  }, 'reply-on-result');
  form('home-form', async () => {
    const key = value('home-key');
    await save({ home: { url: value('home-url'), ...(key ? { key } : {}) } });
    showHome();
    note('Testing…', false, 'home-result');
    const test = await api('home/test', {});
    note(test.ok ? homeSummary(test) : test.error, !test.ok, 'home-result');
  }, 'home-result');
  action($('home-find'), async () => {
    note('Looking for Home Assistant on this network (up to about 15 seconds)…', false, 'home-result');
    const { found } = await api('home/find', {});
    if (!found.length) { note('No Home Assistant answered on this network. You can type its address.', true, 'home-result'); return; }
    $('home-url').value = found[0];
    note(`Found it at ${found[0]}. Paste a token, then Save and test.`, false, 'home-result');
  }, 'home-result');
  action($('home-clear'), async () => {
    await save({ home: { url: '', key: '', clearKey: true } });
    showHome(); note('Home Assistant removed.', false, 'home-result');
  }, 'home-result');

  /** What the Wi-Fi setting is doing now ({ use, route, home, relay } from lib/internet.mjs). */
  function showInternet(now) {
    if (!now) return;
    const missing = 'The relay does not answer: is the Spot plugged into the computer by USB, with relay.mjs running there?';
    const [text, bad] = now.route === 'relay'
      ? (now.relay === false ? [missing, true] : ['Online through the relay: the computer on USB.', false])
      : now.use === 'auto' ? [`Now: Auto, the older choice (its own Wi-Fi, the relay when that has no internet). Pick one.${now.home === false ? ' Its own Wi-Fi has no internet now.' : ''}`, now.home === false]
      : ['Online through its own Wi-Fi.', false];
    note(text, bad, 'internet-result');
  }

  return { load, selectTab, receiveExpression, refreshRecords, showInternet, showAssistant };
}
