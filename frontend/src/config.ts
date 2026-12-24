/** 是否处于 GitHub Pages 离线演示模式（不请求后端）。 */
export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === "true";

/** 解析位于 `frontend/public/demo/` 下的示例 PDF URL（兼容子路径部署）。 */
export function resolveDemoPdfUrl(file: string): string {
  const base = import.meta.env.BASE_URL || "/";
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${normalizedBase}demo/${file}`;
}
