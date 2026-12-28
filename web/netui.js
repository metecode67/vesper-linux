// ------------------------------------------------------------- the network, as the person sees it
const RELAYPY = /*@wisp*/'';
let relayUp = false, relayWhy = '', relayNext = 0, blockedAt = 0; const blockedHosts = new Set();
const relayName = () => { try { return new URL(cfg.relay || cfg.wisp).hostname; } catch { return 'the relay'; } };
function relayShown() {                // the state on the page Network of the settings
  const box = $('#relaystate'); if (!box) return;
  const s = cfg.relay ? 'on' : !cfg.wisp ? 'off' : relayUp ? 'on' : 'wait', left = Math.ceil((relayNext - Date.now()) / 1000), name = relayName();
  const text = cfg.relay ? 'This machine is on the Ethernet relay.' : s === 'off' ? 'No relay: only web sites that allow it can be reached.' : s === 'on' ? `Connected to ${name}. Programs reach everything that the relay lets through.`
    : (relayWhy ? `No connection to ${name}: ${relayWhy}. ` : `Connecting to ${name}. `) + 'Until there is one, only web sites that allow it can be reached.' + (left > 1 ? ` The next attempt is in ${left} seconds.` : '');
  box.dataset.s = s; box.firstChild.textContent = text; box.lastChild.hidden = !(s === 'wait' && relayWhy && left > 1);
}
setInterval(() => { if (relayNext > Date.now() - 2000) relayShown(); }, 1000);
function relayChanged(d) { relayUp = d.on; relayWhy = d.why || ''; relayNext = d.on || !d.wait ? 0 : Date.now() + d.wait; if (d.on) blockedHosts.clear(); relayShown(); }
function setRelay(url) { cfg.wisp = url; saveCfg(); relayUp = false; relayWhy = ''; relayNext = 0; blockedHosts.clear(); post({ t: 'relay', url }); relayShown(); }
// Something in the machine wanted more than it got.  why: '' there is no relay, 'down' it cannot be reached, 'refused' it does not let this through
function blocked(host, port, why) {
  if (cfg.relay || blockedHosts.has(host + port) || Date.now() < blockedAt) return; blockedHosts.add(host + port); blockedAt = Date.now() + 20000;
  const what = port === 443 || port === 80 ? `${host} does not let web pages read it` : `${host}, port ${port}, cannot be reached from a web page`, name = relayName();
  const [head, text, again] = why === 'refused' ? ['The relay refuses this', `${name} does not open connections to ${host}, port ${port}. Another relay may, for example one on your own computer.`]
    : why === 'down' ? ['The relay does not answer', `${what}. It takes the relay, and there is no connection to ${name} at the moment${relayWhy ? `: ${relayWhy}` : ''}. Vesper goes on trying.`, true]
      : ['This takes a relay', `${what}. With a small program on your computer everything can be reached.`];
  const t = toast([el('b', {}, head), el('p', {}, text), el('div', { class: 'btns' }, again ? el('button', { class: 'btn main', onclick: () => { t.remove(); post({ t: 'relay', again: true }); } }, 'Try again now') : null,
    el('button', { class: again ? 'btn' : 'btn main', onclick: () => { t.remove(); openSettings('net'); } }, 'Network settings'), el('button', { class: 'btn', onclick: () => t.remove() }, 'Not now'))], true); t.classList.add('stay');
}
function networkPage(field, text, note) {
  const kind = () => !cfg.wisp ? 'none' : cfg.wisp === defaults.wisp ? 'public' : 'own';
  const mine = () => { const u = address.value.trim(); if (!u) address.focus(); else if (!/^wss?:\/\/[^/\s]+/.test(u)) toast('The address of a relay begins with ws:// or wss://', true); else setRelay(u); };
  const address = el('input', { type: 'text', value: kind() === 'own' ? cfg.wisp : '', placeholder: 'ws://127.0.0.1:8771/…/', spellcheck: false, onchange: mine });
  const own = el('div', { hidden: kind() !== 'own' }, field('Its address', address, 'Changes take effect at once.'),
    el('ol', { class: 'note' }, el('li', {}, 'Save the relay program. It is one file and needs Python 3.8 or newer. ', el('button', { class: 'btn', onclick: () => save('wisp.py', [RELAYPY], 'text/x-python') }, 'Save wisp.py')), el('li', {}, 'Run it in a terminal of your computer: ', el('code', {}, 'python3 wisp.py')), el('li', {}, 'Paste the address it prints into the field above. If the browser asks whether this page may reach your computer or your local network, allow it.')));
  const choice = el('select', { id: 'relaykind', onchange: () => { const k = choice.value; own.hidden = k !== 'own'; if (k === 'own') mine(); else setRelay(k === 'public' ? defaults.wisp : ''); } }, el('option', { value: 'public' }, `Public relay (${new URL(defaults.wisp).hostname})`), el('option', { value: 'own' }, 'A relay of my own'), el('option', { value: 'none' }, 'None, only what this browser may read')); choice.value = kind();
  setTimeout(relayShown);
  return [el('p', { class: 'relay', id: 'relaystate' }, el('span', {}, ''), el('button', { class: 'btn', hidden: true, onclick: () => post({ t: 'relay', again: true }) }, 'Try now')),
    field('Relay', choice, 'A web page can only read sites that allow it. A relay opens every other connection for this machine. Whoever runs it can see where the connections go, and what is in those that are not encrypted. The public one is run by others for everybody: it can be slow, full or away.'), own,
    el('h3', {}, 'Others'), field('Ethernet relay', text('relay', 'wss://relay.example'), 'A server that puts this machine on a real network: tools/relay.py in the source. The relay above is not used then.'), field('CORS proxy', text('corsProxy', 'https://proxy.example/?url={url}'), 'Used when a site refuses the page and no relay gets there. The proxy sees everything in those requests.'), note('These two count from the next start on.')];
}
