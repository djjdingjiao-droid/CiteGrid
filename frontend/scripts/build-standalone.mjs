/** Build a single self-contained offline example. No network access or file picker needed. */
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { build } from "vite";

process.env.VITE_DEMO_MODE = "true";
const files = {};
for (const name of await readdir("public/demo")) {
  if (!/^(orders\.png|(?:invoice|paper|resume)_[a-z_]+\.pdf)$/.test(name)) continue;
  files[name] = (await readFile("public/demo/" + name)).toString("base64");
}
if (Object.keys(files).length !== 7) throw Error("The six public PDFs and orders.png are required");

const built = await build({
  base: "./",
  plugins: [
    {
      name: "inline-pdf-worker",
      enforce: "pre",
      resolveId(id) {
        if (id === "pdfjs-dist/build/pdf.worker.min.mjs?url") return "virtual:embedded-worker";
      },
      load(id) {
        if (id === "virtual:embedded-worker") return "export default globalThis.__citegridDemoFiles.worker";
      },
    },
  ],
  define: { "import.meta.env.CITEGRID_EMBEDDED_DEMO": "globalThis.__citegridDemoFiles" },
  build: { write: false, copyPublicDir: false, rolldownOptions: { output: { codeSplitting: false } } },
});
const output = built.output;
const chunks = output.filter((o) => o.type === "chunk");
const css = output
  .filter((o) => o.fileName.endsWith(".css"))
  .map((o) => o.source)
  .join("\n");
if (!css || chunks.length !== 1 || output.some((o) => o.fileName.endsWith(".mjs")))
  throw Error("Unexpected external resources");
const code = chunks[0].code;
if (!code.includes("__citegridDemoFiles.worker") || !code.includes("orders.png"))
  throw Error("Missing inline resources");
const logo = "data:image/svg+xml;base64," + (await readFile("public/favicon.svg")).toString("base64");
const workerData = (await readFile("node_modules/pdfjs-dist/build/pdf.worker.min.mjs")).toString("base64");
const html =
  '<!doctype html><html lang="zh-CN" data-theme="light" data-citegrid="demo"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src blob: data:\">" +
  '<link rel="icon" href="' +
  logo +
  '"><title>CiteGrid · Offline demo</title><style>' +
  css +
  '</style></head><body><div id="root"></div><script type="module">' +
  "const fileURL=(s,type)=>URL.createObjectURL(new Blob([Uint8Array.from(atob(s),c=>c.charCodeAt(0))],{type}));" +
  'const embeddedWorker=fileURL("' +
  workerData +
  '","text/javascript");' +
  "globalThis.__citegridDemoFiles=Object.fromEntries(Object.entries(" +
  JSON.stringify(files) +
  ').map(([name,s])=>[name,fileURL(s,name.endsWith(".png")?"image/png":"application/pdf")]));\n' +
  'globalThis.__citegridDemoFiles.logo="' +
  logo +
  '";globalThis.__citegridDemoFiles.worker=embeddedWorker;\n' +
  code.replace(/<\/script/gi, "<\\/script") +
  "</script></body></html>";
await mkdir("dist-demo", { recursive: true });
await writeFile("dist-demo/CiteGrid-offline.html", html);
console.log("CiteGrid-offline.html", Buffer.byteLength(html), "bytes");
