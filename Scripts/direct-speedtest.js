// 直连网速测试（Loon generic 脚本）
// 测速端点：全球网测（信通院）节点。所有请求强制走 DIRECT，不经过代理。
// 流程：节点匹配 -> 申请测速会话(token) -> 下载/上传测速 -> 结束会话。

const NODE = "DIRECT";
const IMEI = "TS" + Math.random().toString(16).slice(2, 18).toUpperCase().padEnd(16, "0");
const MODEL = "Android";
const BANDWIDTH = 200;
const DOWN_BYTES = 25 * 1024 * 1024; // 下载测速取 25 MB（Range）
const UP_BYTES = 5 * 1024 * 1024;    // 上传测速 5 MB

// ---- MD5（token 计算用）----
function md5(input) {
  function rl(n, c) { return (n << c) | (n >>> (32 - c)); }
  function add(x, y) {
    const l = (x & 0xffff) + (y & 0xffff);
    const m = (x >> 16) + (y >> 16) + (l >> 16);
    return (m << 16) | (l & 0xffff);
  }
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
             5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
             4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
             6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const bytes = [];
  for (let i = 0; i < input.length; i++) bytes.push(input.charCodeAt(i) & 0xff);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 0; i < 8; i++) bytes.push((bitLen / Math.pow(2, 8 * i)) & 0xff);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < bytes.length; off += 64) {
    const M = [];
    for (let i = 0; i < 16; i++)
      M[i] = bytes[off + i*4] | (bytes[off + i*4 + 1] << 8) | (bytes[off + i*4 + 2] << 16) | (bytes[off + i*4 + 3] << 24);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16)      { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5*i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D;          g = (3*i + 5) % 16; }
      else             { F = C ^ (B | ~D);       g = (7*i) % 16; }
      F = add(add(add(F, A), K[i]), M[g]);
      A = D; D = C; C = B;
      B = add(B, rl(F, S[i]));
    }
    a0 = add(a0, A); b0 = add(b0, B); c0 = add(c0, C); d0 = add(d0, D);
  }
  let out = "";
  [a0, b0, c0, d0].forEach((n) => {
    for (let i = 0; i < 4; i++) out += ("0" + ((n >> (8*i)) & 0xff).toString(16)).slice(-2);
  });
  return out;
}

// ---- HTTP 封装 ----
function req(method, url, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const params = {
      url: url, node: NODE, timeout: opts.timeout || 30000,
      headers: opts.headers || {}, "binary-mode": !!opts.binary
    };
    if (opts.body !== undefined) params.body = opts.body;
    $httpClient[method](params, (err, resp, data) => {
      const ms = Date.now() - start;
      if (err) return reject(new Error(String(err)));
      const len = data ? (data.length !== undefined ? data.length : 0) : 0;
      resolve({ ms: ms, status: resp ? resp.status : 0, bytes: len, data: data || "" });
    });
  });
}

function mbps(bytes, ms) { return ms ? (bytes * 8 / (ms / 1000) / 1e6).toFixed(1) : "0"; }

async function main() {
  // 1) 节点匹配（按出口 IP 就近）
  const match = await req("get",
    "https://dlcv2.cnspeedtest.cn:8443/dataServer/mobilematch_many.php?network=5&ipv6=0&model=Android&pkg=com.cnspeedtest.globalspeed",
    { timeout: 15000 });
  const nodes = JSON.parse(match.data);
  if (!nodes || !nodes.length) throw new Error("没有匹配到测速节点");
  const n = nodes[0];
  const base = "http://" + n.hostip + ":" + n.port;
  const nodeName = n.hostname || (n.pname + n.city);

  // 2) 申请测速会话
  const t = Math.floor(Date.now() / 1000);
  const token = md5(md5("model=" + MODEL + "&imei=" + IMEI) +
                    md5("stime=" + t + "&band=" + BANDWIDTH + "&rand=12345555"));
  const sess = await req("get",
    base + "/speed/dovalid?key=&flag=true&bandwidth=" + BANDWIDTH +
    "&model=" + MODEL + "&imei=" + IMEI + "&time=" + t +
    "&app=globalspeed&token=" + token + "&pkg=com.cnspeedtest.globalspeed",
    { timeout: 15000, headers: { "Accept-Encoding": "gzip" } });
  const reply = String(sess.data).trim();
  if (reply.indexOf("1-") !== 0) throw new Error("会话申请失败：" + reply);
  const key = reply.substring(2);
  const ping = sess.ms;

  // 3) 下载测速（Range 取一段，避免拉满 1G）
  const down = await req("get",
    base + "/speed/File(1G).dl?r=" + Math.floor(Date.now() / 1000) + "&key=" + key,
    { timeout: 60000, binary: true,
      headers: { "Range": "bytes=0-" + (DOWN_BYTES - 1), "Accept": "*/*", "Accept-Encoding": "identity" } });
  if (down.status >= 400) throw new Error("下载测速被拒（HTTP " + down.status + "）");
  const downMbps = mbps(down.bytes, down.ms);

  // 4) 上传测速
  let upMbps = null;
  try {
    const boundary = "00content0boundary00";
    const head = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"upload\";filename=\"SPEED\"\r\n\r\n";
    const body = head + "0".repeat(UP_BYTES) + "\r\n--" + boundary + "--\r\n";
    const up = await req("post", base + "/speed/doAnalsLoad.do", {
      timeout: 60000, body: body,
      headers: { "Key": key, "Content-Type": "multipart/form-data;boundary=" + boundary,
                 "Cache-Control": "no-cache", "Charset": "UTF-8" }
    });
    if (up.status < 400) upMbps = mbps(UP_BYTES, up.ms);
  } catch (e) { upMbps = null; }

  // 5) 结束会话（失败忽略）
  try { await req("post", base + "/speed/dovalid?key=" + key, { timeout: 10000, body: "" }); } catch (e) {}

  const lines = [
    "⬇️ 下载：" + downMbps + " Mbps",
    "⬆️ 上传：" + (upMbps === null ? "测速失败" : upMbps + " Mbps"),
    "⏱️ 延迟：" + ping + " ms",
    "节点：" + nodeName + "（全球网测）",
    "出口：DIRECT（直连，不走代理）"
  ];
  $notification.post("直连网速测试", "下载 " + downMbps + " Mbps", lines.join("\n"));
  $done({ title: "直连网速测试", content: lines.join("\n") });
}

main().catch((e) => {
  $notification.post("直连网速测试", "测速失败", String(e && e.message || e));
  $done({ title: "直连网速测试", content: "测速失败：" + String(e && e.message || e) });
});
