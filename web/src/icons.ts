const SVG_ATTRS =
  'width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

function svg(body: string): string {
  return `<svg ${SVG_ATTRS}>${body}</svg>`;
}

export const icons = {
  sidebar: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'),
  folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  folderOpen: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 10h18l-1.5 9a2 2 0 0 1-2 1.5H6.5a2 2 0 0 1-2-1.5z"/>'),
  file: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'),
  image: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'),
  drawing: svg('<path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/>'),
  chevronRight: svg('<polyline points="9 6 15 12 9 18"/>'),
  chevronDown: svg('<polyline points="6 9 12 15 18 9"/>'),
  chevronsUpDown: svg('<polyline points="7 15 12 20 17 15"/><polyline points="7 9 12 4 17 9"/>'),
  user: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'),
  tag: svg('<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'),
  plus: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
  folderPlus: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/>'),
  refresh: svg('<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>'),
  edit: svg('<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>'),
  trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'),
  moon: svg('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'),
  gitBranch: svg('<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>'),
  arrowDown: svg('<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>'),
  upload: svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'),
  logout: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>'),
  close: svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
  save: svg('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>'),
  command: svg('<path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z"/>'),
  eye: svg('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'),
  split: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="12" y1="3" x2="12" y2="21"/>'),
  code: svg('<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>'),
  calendar: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>'),
  graph: svg('<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="7" r="2.5"/><circle cx="7" cy="18" r="2.5"/><circle cx="18" cy="17" r="2.5"/><line x1="8.4" y1="6.4" x2="15.5" y2="6.9"/><line x1="6.3" y1="8.5" x2="6.8" y2="15.5"/><line x1="8.2" y1="7.7" x2="16" y2="15.3"/><line x1="18" y1="9.5" x2="18" y2="14.5"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
};

export function brandLogoSvg(size = 34): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">
  <rect x="8" y="1" width="1" height="1" fill="#102b38"/>
  <rect x="7" y="2" width="1" height="1" fill="#102b38"/>
  <rect x="8" y="2" width="1" height="1" fill="#1c6570"/>
  <rect x="9" y="2" width="1" height="1" fill="#102b38"/>
  <rect x="7" y="3" width="1" height="1" fill="#102b38"/>
  <rect x="8" y="3" width="1" height="1" fill="#56ebd2"/>
  <rect x="9" y="3" width="1" height="1" fill="#102b38"/>
  <rect x="13" y="3" width="1" height="1" fill="#4ee3cf"/>
  <rect x="6" y="4" width="1" height="1" fill="#102b38"/>
  <rect x="7" y="4" width="1" height="1" fill="#1c6570"/>
  <rect x="8" y="4" width="1" height="1" fill="#28b3a8"/>
  <rect x="9" y="4" width="1" height="1" fill="#13414e"/>
  <rect x="10" y="4" width="1" height="1" fill="#102b38"/>
  <rect x="2" y="5" width="1" height="1" fill="#4ee3cf"/>
  <rect x="5" y="5" width="1" height="1" fill="#102b38"/>
  <rect x="6" y="5" width="1" height="1" fill="#1c6570"/>
  <rect x="7" y="5" width="1" height="1" fill="#a6ffec"/>
  <rect x="8" y="5" width="1" height="1" fill="#56ebd2"/>
  <rect x="9" y="5" width="2" height="1" fill="#13414e"/>
  <rect x="11" y="5" width="1" height="1" fill="#102b38"/>
  <rect x="4" y="6" width="1" height="1" fill="#102b38"/>
  <rect x="5" y="6" width="1" height="1" fill="#1c6570"/>
  <rect x="6" y="6" width="1" height="1" fill="#a6ffec"/>
  <rect x="7" y="6" width="1" height="1" fill="#ebfffb"/>
  <rect x="8" y="6" width="2" height="1" fill="#28b3a8"/>
  <rect x="10" y="6" width="1" height="1" fill="#0c2934"/>
  <rect x="11" y="6" width="1" height="1" fill="#13414e"/>
  <rect x="12" y="6" width="1" height="1" fill="#07141c"/>
  <rect x="4" y="7" width="1" height="1" fill="#102b38"/>
  <rect x="5" y="7" width="1" height="1" fill="#1c6570"/>
  <rect x="6" y="7" width="1" height="1" fill="#a6ffec"/>
  <rect x="7" y="7" width="1" height="1" fill="#56ebd2"/>
  <rect x="8" y="7" width="1" height="1" fill="#28b3a8"/>
  <rect x="9" y="7" width="1" height="1" fill="#56ebd2"/>
  <rect x="10" y="7" width="1" height="1" fill="#a6ffec"/>
  <rect x="11" y="7" width="1" height="1" fill="#13414e"/>
  <rect x="12" y="7" width="1" height="1" fill="#07141c"/>
  <rect x="3" y="8" width="1" height="1" fill="#102b38"/>
  <rect x="4" y="8" width="1" height="1" fill="#1c6570"/>
  <rect x="5" y="8" width="1" height="1" fill="#56ebd2"/>
  <rect x="6" y="8" width="1" height="1" fill="#28b3a8"/>
  <rect x="7" y="8" width="1" height="1" fill="#56ebd2"/>
  <rect x="8" y="8" width="1" height="1" fill="#a6ffec"/>
  <rect x="9" y="8" width="1" height="1" fill="#ebfffb"/>
  <rect x="10" y="8" width="1" height="1" fill="#56ebd2"/>
  <rect x="11" y="8" width="1" height="1" fill="#13414e"/>
  <rect x="12" y="8" width="1" height="1" fill="#0c2934"/>
  <rect x="13" y="8" width="1" height="1" fill="#07141c"/>
  <rect x="3" y="9" width="1" height="1" fill="#102b38"/>
  <rect x="4" y="9" width="1" height="1" fill="#1c6570"/>
  <rect x="5" y="9" width="2" height="1" fill="#28b3a8"/>
  <rect x="7" y="9" width="1" height="1" fill="#13414e"/>
  <rect x="8" y="9" width="2" height="1" fill="#56ebd2"/>
  <rect x="10" y="9" width="1" height="1" fill="#a6ffec"/>
  <rect x="11" y="9" width="1" height="1" fill="#13414e"/>
  <rect x="12" y="9" width="1" height="1" fill="#0c2934"/>
  <rect x="13" y="9" width="1" height="1" fill="#07141c"/>
  <rect x="3" y="10" width="1" height="1" fill="#102b38"/>
  <rect x="4" y="10" width="2" height="1" fill="#13414e"/>
  <rect x="6" y="10" width="2" height="1" fill="#28b3a8"/>
  <rect x="8" y="10" width="1" height="1" fill="#0c2934"/>
  <rect x="9" y="10" width="3" height="1" fill="#13414e"/>
  <rect x="12" y="10" width="1" height="1" fill="#0c2934"/>
  <rect x="13" y="10" width="1" height="1" fill="#07141c"/>
  <rect x="4" y="11" width="1" height="1" fill="#102b38"/>
  <rect x="5" y="11" width="1" height="1" fill="#13414e"/>
  <rect x="6" y="11" width="1" height="1" fill="#56ebd2"/>
  <rect x="7" y="11" width="2" height="1" fill="#28b3a8"/>
  <rect x="9" y="11" width="2" height="1" fill="#13414e"/>
  <rect x="11" y="11" width="1" height="1" fill="#0c2934"/>
  <rect x="12" y="11" width="1" height="1" fill="#07141c"/>
  <rect x="5" y="12" width="1" height="1" fill="#102b38"/>
  <rect x="6" y="12" width="1" height="1" fill="#0c2934"/>
  <rect x="7" y="12" width="2" height="1" fill="#28b3a8"/>
  <rect x="9" y="12" width="2" height="1" fill="#0c2934"/>
  <rect x="11" y="12" width="1" height="1" fill="#07141c"/>
  <rect x="14" y="12" width="1" height="1" fill="#4ee3cf"/>
  <rect x="6" y="13" width="5" height="1" fill="#07141c"/>
</svg>`;
}
