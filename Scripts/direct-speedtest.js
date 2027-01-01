// 直连网速测试（Loon generic 脚本）
// 所有请求都强制走 DIRECT，不经过任何代理节点，测的是本机宽带/蜂窝的真实速度。
// 测速端点用 Cloudflare 官方测速服务 speed.cloudflare.com。

const NODE = "DIRECT";
const DOWN_BYTES = 10000000; // 下载测速 10 MB
const UP_BYTES = 2000000;    // 上传测速 2 MB
const PING_TIMES = 3;

function now() { return Date.now(); }

function get(url, timeout) {
  return new Promise((resolve, reject) => {
    const start = now();
    $httpClient.get(
      { url: url, node: NODE, timeout: timeout || 30000, headers: { "User-Agent": "Loon-DirectSpeedTest/1.0" } },
      (err, resp, data) => {
        if (err) return reject(err);
        resolve({ ms: now() - start, status: resp ? resp.status : 0, bytes: data ? data.length : 0, data: data || "" });
      }
    );
  });
}

function post(url, body, timeout) {
  return new Promise((resolve, reject) => {
    const start = now();
    $httpClient.post(
      { url: url, node: NODE, timeout: timeout || 30000, body: body, headers: { "User-Agent": "Loon-DirectSpeedTest/1.0", "Content-Type": "application/octet-stream" } },
      (err, resp, data) => {
        if (err) return reject(err);
        resolve({ ms: now() - start, status: resp ? resp.status : 0 });
      }
    );
  });
}

function mbps(bytes, ms) {
  if (!ms) return "0";
  return (bytes * 8 / (ms / 1000) / 1000000).toFixed(1);
}

async function main() {
  // 1) 延迟：小请求测 3 次取最小
  let ping = null;
  for (let i = 0; i < PING_TIMES; i++) {
    try {
      const r = await get("https://speed.cloudflare.com/__down?bytes=0", 10000);
      if (ping === null || r.ms < ping) ping = r.ms;
    } catch (e) { /* 单次失败忽略 */ }
  }

  // 2) 下载
  const down = await get("https://speed.cloudflare.com/__down?bytes=" + DOWN_BYTES, 60000);
  const downMbps = mbps(down.bytes || DOWN_BYTES, down.ms);

  // 3) 上传
  let upMbps = null;
  try {
    const payload = "0".repeat(UP_BYTES);
    const up = await post("https://speed.cloudflare.com/__up", payload, 60000);
    upMbps = mbps(UP_BYTES, up.ms);
  } catch (e) { upMbps = null; }

  const lines = [
    "⬇️ 下载：" + downMbps + " Mbps",
    "⬆️ 上传：" + (upMbps === null ? "测速失败" : upMbps + " Mbps"),
    "⏱️ 延迟：" + (ping === null ? "—" : ping + " ms"),
    "出口：DIRECT（直连，不走代理）"
  ];
  $notification.post("直连网速测试", "下载 " + downMbps + " Mbps", lines.join("\n"));
  $done({ title: "直连网速测试", content: lines.join("\n") });
}

main().catch((e) => {
  $notification.post("直连网速测试", "测速失败", String(e));
  $done({ title: "直连网速测试", content: "测速失败：" + String(e) });
});
