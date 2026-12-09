/**
 * Lista dozwolonych kanałów IPC.
 *
 * Plik nie może mieć żadnych zależności zewnętrznych – importuje go
 * sandboxowany preload, który nie ma dostępu do node_modules.
 */
export const INVOKE_CHANNELS = [
  'browser:launch',
  'browser:close',
  'browser:navigate',
  'browser:getStatus',
  'browser:setViewport',
  'browser:back',
  'browser:forward',
  'browser:reload',
  'browser:activateTab',
  'browser:closeTab',
  'session:check',
  'session:clearProfile',
  'config:get',
  'config:chooseDirectory',
  'config:resetToDefault',
  'app:relaunch',
  'recorder:start',
  'recorder:pause',
  'recorder:resume',
  'recorder:stop',
  'recorder:getStatus',
  'recorder:addSteps',
  'project:open',
  'project:save',
  'project:restore',
  'project:recent',
  'project:getEnvironment',
  'project:setEnvironment',
  'project:legacyScenarios',
  'app:menuState',
  'app:contextMenu',
  'app:closeWindow',
  'environments:list',
  'environments:save',
  'environments:delete',
  'environments:chooseFilesDir',
  'secrets:list',
  'secrets:set',
  'secrets:delete',
  'files:list',
  'files:add',
  'files:delete',
  'picker:pick',
  'picker:cancel',
  'selector:test',
  'runner:start',
  'runner:stop',
  'runner:getStatus',
  'runs:list',
  'runs:get',
  'runs:delete',
  'runs:screenshot',
  'runs:openFolder',
  'export:check',
  'export:save',
  'import:choose',
  'import:commit',
  'import:cancel',
  'import:takePending',
] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];

export const EVENT_CHANNELS = ['browser:status', 'recorder:status', 'runner:status', 'import:opened', 'menu:command', 'project:openRequested'] as const;

export type EventChannel = (typeof EVENT_CHANNELS)[number];

export function isInvokeChannel(value: unknown): value is InvokeChannel {
  return typeof value === 'string' && (INVOKE_CHANNELS as readonly string[]).includes(value);
}

export function isEventChannel(value: unknown): value is EventChannel {
  return typeof value === 'string' && (EVENT_CHANNELS as readonly string[]).includes(value);
}
