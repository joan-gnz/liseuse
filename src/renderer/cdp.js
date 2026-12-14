// Cahier de Prépa: the documents are updated in the background at launch (main process, src/cahier.js).
// The state shows in the top bar; hover it for the detail, click it to sync again (or to log in).
import { $, api, ctx, command } from './core.js';
import { reopenCurrent } from './viewer.js';
import { renderFiles } from './sidebar.js';

let hideTimer;
api.cdp.onStatus(async (s) => {
  const b = $('cdp-status');
  clearTimeout(hideTimer);
  b.hidden = false;
  b.dataset.state = s.state;
  if (s.state === 'login') {
    if (s.plain) $('cdp-where').textContent = 'Les identifiants restent sur cet ordinateur, mais sans chiffrement : le Linux du Chromebook n\'en propose pas.';
    b.querySelector('span').textContent = 'Cahier de Prépa : se connecter';
    b.title = 'Connecte-toi pour que les documents se mettent à jour à chaque lancement';
    if (s.text || s.ask) showLogin(s.text || '');
    return;
  }
  b.querySelector('span').textContent = s.text;
  b.title = (s.detail ? s.detail + '\n\n' : '') + (s.state === 'running' ? '' : 'Clic : mettre à jour maintenant');
  if (s.state !== 'done') return;
  if (s.changed && ctx.workspace) { try { ctx.files = await api.listPdfs(ctx.workspace); renderFiles(); } catch {} }
  const cur = ctx.currentFile?.toLowerCase();
  // The open PDF was replaced by a new version: open the new one at the same page (after Claude's answer).
  if (cur && s.replaced.some((f) => f.toLowerCase() === cur)) ctx.whenIdle(reopenCurrent);
  if (!s.changed && !s.detail) hideTimer = setTimeout(() => { b.hidden = true; }, 8000);
});
function showLogin(err = '') {
  $('cdp-err').textContent = err;
  if (!$('cdp-login').open) $('cdp-login').showModal();
  $('cdp-user').focus();
}
$('cdp-status').onclick = () => ($('cdp-status').dataset.state === 'login' ? showLogin() : api.cdp.sync());
$('cdp-cancel').onclick = () => $('cdp-login').close();
$('cdp-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const user = $('cdp-user').value.trim(), pass = $('cdp-pass').value;
  if (!user || !pass) { $('cdp-err').textContent = 'Remplis les deux champs.'; return; }
  const err = await api.cdp.login(user, pass);
  if (err) { $('cdp-err').textContent = err; return; }
  $('cdp-pass').value = '';
  $('cdp-login').close();
});
command('cdp-sync', { title: 'Mettre à jour depuis Cahier de Prépa', group: 'Fichiers', run: () => api.cdp.sync() });
command('cdp-login', { title: 'Cahier de Prépa : identifiants…', group: 'Fichiers', run: () => showLogin() });
