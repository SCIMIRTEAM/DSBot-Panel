const paths = {
  plugins: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6m-3-3h6',
  market: 'M3 10l2-6h14l2 6q-2 4-6 1-3 3-6 0-4 3-6-1M5 13v7h14v-7M10 20v-5h4v5',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 11l3 3 5-5',
  cloud: 'M6 18a5 5 0 010-10 7 7 0 0113 2 4 4 0 010 8z',
  pencil: 'M4 16L16 4a2.83 2.83 0 014 4L8 20l-5 1zM14 6l4 4',
  bot: 'M12 3v4M10 3h4M6 7h12q3 0 3 3v7q0 3-3 3H6q-3 0-3-3v-7q0-3 3-3M8 12v3m8-3v3M1 12v3m22-3v3',
  accounts: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  'login-qr': 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4v4m-7-1v1m7-7v1',
  logs: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  api: 'M3 7h4m4 0h10M7 5h4v4H7zM3 17h10m4 0h4m-8-2h4v4h-4z',
  contacts:
    'M2 20v-2a6 5 0 0112 0v2M8 3a4 4 0 100 8 4 4 0 100-8M16 4a4 4 0 010 7m1 3q5 0 5 6',
  messages:
    'M6 4h12q3 0 3 3v9q0 3-3 3H9l-6 3V7q0-3 3-3M8 11h.2m3.8 0h.2m3.8 0h.2',
  versions: 'M12 16V3m-6 6 6-6 6 6M3 15v5h18v-5',
  settings:
    'M12 2l3 2 4 .5 1 4 2 3.5-2 3.5-1 4-4 .5-3 2-3-2-4-.5-1-4L2 12l2-3.5 1-4 4-.5zM12 8a4 4 0 100 8 4 4 0 100-8',
  exit: 'M10 4H4v16h6m0-8h12m-5-5 5 5-5 5',
  menu: 'M3 6h18M3 12h18M3 18h18',
  plus: 'M12 4v16M4 12h16',
  stop: 'M5 5h14v14H5z',
  play: 'M6 4v16l14-8z',
  restart: 'M20 10a8 8 0 10-1 7M20 4v6h-6',
  trash: 'M3 6h18M9 3h6M6 6l1 15h10l1-15m-6 4v7',
  ok: 'M12 2a10 10 0 100 20 10 10 0 100-20M7 12l3 3 7-7',
  alert: 'M12 2l10 19H2zM12 9v5m0 3v.2',
  clock: 'M12 2a10 10 0 100 20 10 10 0 100-20M12 6v6l4 2',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h.2M7 17h.2',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  close: 'M6 6l12 12M6 18 18 6',
}
export const icon = (k) =>
  paths[k]
    ? `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[k]}"/></svg>`
    : ''
