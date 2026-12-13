const drawings = {
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none" /></>,
  device: <><path d="M5 17V5a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v12M5 17l-2 3h18l-2-3H5Z" /></>,
  camera: <><rect x="2.5" y="6" width="13" height="12" rx="2" /><path d="m15.5 10 6-3v10l-6-3" /></>,
  upload: <path d="M12 16V3m-5 5 5-5 5 5M4 17v4h16v-4" />,
  download: <path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4" />,
  mic: <><rect x="9" y="2.5" width="6" height="12" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5m-3 0h6" /></>,
  stop: <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" />,
  play: <path d="M8 5v14l11-7L8 5Z" fill="currentColor" stroke="none" />,
  pause: <><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></>,
  restart: <><path d="M4 11a8 8 0 0 1 13.5-5.8L21 8m0-5v5h-5M20 13a8 8 0 0 1-13.5 5.8L3 16m0 5v-5h5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" /></>,
  wand: <><path d="m4 20 11-11 3 3L7 23l-3-3Zm8-8 3 3M6 3v6M3 6h6m10-4v5m-2.5-2.5h5" /></>,
  minus: <path d="M5 12h14" />,
  plus: <path d="M5 12h14M12 5v14" />,
  check: <path d="m5 12 4.5 4.5L19 7" />,
}

export function Icon({ name }: { name: keyof typeof drawings }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{drawings[name]}</svg>
}
