/** Portable plugin layout entries never carry store installation identifiers. */
export function pluginLayoutError(item: Record<string, unknown>): string | null {
  if (Object.keys(item).some(key => !['type', 'plugin', 'block', 'title', 'width', 'settings'].includes(key))) return 'unknown plugin entry key';
  if (typeof item.plugin !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(item.plugin)) return 'invalid plugin slug';
  if (typeof item.block !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,119}$/.test(item.block)) return 'invalid plugin block type';
  if (item.title !== undefined && (typeof item.title !== 'string' || item.title.length > 120)) return 'invalid plugin title';
  if (item.width !== undefined && item.width !== 'full' && item.width !== 'container') return 'invalid plugin width';
  if (item.settings !== undefined && (!item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings))) return 'plugin settings must be an object';
  const settings = JSON.stringify(item.settings ?? {});
  if (Buffer.byteLength(settings, 'utf8') > 8 * 1024) return 'plugin settings exceed 8 KB';
  if (/"(?:installation_?id|plugin_?id|plugin_?installation_?id)"\s*:/i.test(settings)) return 'plugin settings cannot contain installation or plugin IDs';
  return null;
}
