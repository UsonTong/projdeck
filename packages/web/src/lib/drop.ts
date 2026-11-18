/**
 * 读取拖放数据。文件管理器拖进来的是 File；微信等应用拖出的图片往往不是 File，
 * 而是 text/uri-list（file:// 或 http 地址）、text/html 里的 <img>，或者只是一段文字。
 * 必须在 drop 事件里同步调用：事件结束后 DataTransfer 就读不到内容了。
 */
export interface DropPayload {
  files: File[];
  /** 可以下载下来再上传的 http(s) / data: 地址 */
  urls: string[];
  /** 本机文件路径（来自 file:// 地址），浏览器无权读取，只能把路径本身交给终端 */
  paths: string[];
  text: string;
  types: string[];
}

export function readDrop(dt: DataTransfer): DropPayload {
  const types = [...dt.types];
  const files = [...dt.files];
  if (!files.length) {
    for (const item of dt.items) {
      if (item.kind !== "file") continue;
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }

  const urls: string[] = [];
  const paths: string[] = [];
  const addUri = (uri: string) => {
    if (uri.startsWith("file://")) {
      try {
        const path = decodeURIComponent(new URL(uri).pathname);
        if (!paths.includes(path)) paths.push(path);
      } catch {
        // 不是合法地址就忽略
      }
    } else if (/^(https?:|data:image\/)/.test(uri) && !urls.includes(uri)) urls.push(uri);
  };
  for (const line of dt.getData("text/uri-list").split(/\r?\n/)) {
    const uri = line.trim();
    if (uri && !uri.startsWith("#")) addUri(uri);
  }
  const html = dt.getData("text/html");
  if (html && !urls.length && !paths.length) {
    const src = new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src");
    if (src) addUri(src);
  }
  const text = dt.getData("text/plain");
  // 有的应用只给 text/plain 形式的 file:// 地址
  if (!urls.length && !paths.length && /^file:\/\/\S+$/.test(text.trim())) addUri(text.trim());

  return { files, urls, paths, text, types };
}

/** 把图片地址下载成 File。跨域且对方不允许时会失败。 */
export async function fetchAsFile(url: string): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
  const blob = await res.blob();
  const type = blob.type || "application/octet-stream";
  const fromUrl = url.startsWith("data:") ? "" : decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  const name = fromUrl || `dropped.${type.split("/")[1]?.split("+")[0] || "bin"}`;
  return new File([blob], name, { type });
}

/** 终端路径需要转义空格等字符 */
export const shellQuote = (path: string) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`);
