// Conversations and post-its of the open PDF, saved next to the app in data/ (shared between PCs through
// OneDrive). store = { file, convs: { [key]: { anchor, messages, updated } }, deleted: { [key]: time }, marks }.
import { api, ctx } from './core.js';

export function saveStore(s = ctx.store, file = ctx.currentFile) { return s && file ? api.saveConvs(file, s) : Promise.resolve(); }
export async function loadStore(file) {
  const s = await api.loadConvs(file);
  s.convs ??= {};
  return s;
}
// A deletion is dated, so the other PC's copy of the discussion does not bring it back.
export function markDeleted(s, key) { delete s.convs[key]; s.deleted = { ...s.deleted, [key]: Date.now() }; }
