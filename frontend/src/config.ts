/** 是否处于 GitHub Pages 离线演示模式（不请求后端）。 */
export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";

/** 解析位于 `frontend/public/demo/` 下的示例文档 URL（兼容子路径部署）。 */
export function resolveDemoPdfUrl(file: string): string {
  const embedded = import.meta.env.CITEGRID_EMBEDDED_DEMO as Record<string,string> | undefined;
  if (IS_DEMO_MODE && embedded?.[file]) return embedded[file];
  const base = import.meta.env.BASE_URL || "/";
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${normalizedBase}demo/${file}`;
}

// Keep the static imports behind build-time branches. Production wheels contain no sample data.
export async function loadDemoData() {
  if (import.meta.env.VITE_DEMO_MODE === "true") return import("./data/demoData");
  throw new Error("Demo data unavailable in local mode");
}

export async function loadDemoOrders() {
  if (import.meta.env.VITE_DEMO_MODE === "true") return import("./data/demoOrders");
  throw new Error("Demo data unavailable in local mode");
}
