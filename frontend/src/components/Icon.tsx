// Shared 24-unit stroke grid. All interactive names belong to the controls.
const paths = {
  sidebar: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16",
  file: "M13 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9l-6-6Zm0 0v6h6M9 13h6m-6 4h4",
  files: "M4 7v13h11M8 3h9l3 3v10H8ZM12 9h4m-4 3h3",
  upload: "M12 16V3m-5 5 5-5 5 5M4 15v4q0 2 2 2h12q2 0 2-2v-4",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4",
  schema: "M3 6h6m4 0h8M3 12h12m4 0h2M3 18h3m4 0h11M9 4v4m6 2v4m-9 2v4",
  model: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3m6 4h-2m2 6h-2M9 19v3m6-3v3M3 9h2m-2 6h2",
  terminal: "M4 5h16q1 0 1 1v12q0 1-1 1H4q-1 0-1-1V6q0-1 1-1ZM7 9l3 3-3 3m6 0h4",
  moon: "M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  star: "m12 2 3 6.4 7 1-5 5 1.2 7L12 18l-6.2 3.4L7 14.4l-5-5 7-1Z",
  close: "M6 6l12 12M6 18 18 6",
  add: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  next: "m9 6 6 6-6 6",
  prev: "m15 6-6 6 6 6",
  fit: "M3 4v16m18 0V4M6 12h12m-9-3-3 3 3 3m6-6 3 3-3 3",
  rotate: "M20 9a8 8 0 1 0 .4 5M20 3v6h-6M9 10h5v6H9z",
  select: "M4 8V4h4m3 0h2m3 0h4v4m0 3v2m0 3v4h-4m-3 0h-2m-3 0H4v-4m0-3v-2",
  focus: "M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M8 10h8v4H8z",
  blocks: "M3 4h18v6H3zM3 14h7v6H3zm11 0h7v6h-7z",
  review: "M10 6h11M10 12h11M10 18h11M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2",
  table: "M3 4h18v16H3zM3 9h18M3 14h18M10 9v11",
  check: "m4 12 5 5L20 6",
  refresh: "M20 10a8 8 0 1 0-1 7M20 4v6h-6",
  edit: "M4 16 16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1ZM14 6l4 4",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.5",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
  filter: "M3 5h18l-7 8v6l-4 2v-8Z",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  extract: "M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M7 9h10M7 12h10M7 15h6",
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
