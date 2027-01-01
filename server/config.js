import { fileURLToPath } from 'node:url'
const e = process.env
export const version = '0.1.0',
  port = Number(e.DSBOT_PORT || 8080),
  bind = e.DSBOT_BIND || '0.0.0.0',
  dir = e.DSBOT_DATA_DIR || '/var/lib/dsbot-panel',
  root =
    e.DSBOT_PUBLIC_DIR || fileURLToPath(new URL('../public/', import.meta.url)),
  dataDir = e.DSBOT_NAPUKETTO_DATA_DIR || '/var/lib/napuketto',
  journal = e.DSBOT_JOURNALCTL || '/usr/bin/journalctl',
  helper = e.DSBOT_HELPER_BIN || '/usr/local/libexec/dsbot-panel/helper'
export const fail = (status, message) => {
  throw Object.assign(new Error(message), { status })
}
export const qqPattern = /^[1-9]\d{4,10}$/
export const pluginsDir = e.DSBOT_PLUGINS_DIR || '/opt/dsbot-panel/plugins'
export const pluginRunDir = e.DSBOT_PLUGIN_RUN_DIR || '/run/dsbot-panel/plugins'
export const sdkDir = e.DSBOT_SDK_DIR || fileURLToPath(new URL('../sdk/', import.meta.url))
export const bundledPluginsDir = e.DSBOT_BUNDLED_PLUGINS_DIR || fileURLToPath(new URL('../bundled-plugins/', import.meta.url))
export const pluginIdPattern = /^[a-z0-9][a-z0-9-]{1,39}$/
