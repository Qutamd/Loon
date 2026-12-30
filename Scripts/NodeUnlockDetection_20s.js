/*
 * 节点下载测速（固定时长版）
 * 适用：Loon
 *
 * 参数：
 *   title=节点网速测试
 *   seconds=20       测速时长（秒，默认20）
 *   chunk=1          每次下载的数据量（MB，默认1）
 *   timeout=5000     单次下载请求超时（毫秒，默认5000）
 *
 * 示例：
 *   title=节点网速测试&seconds=20&chunk=1&timeout=5000
 *
 * 说明：
 *   Loon 的 $httpClient.get() 是请求完成后回调，不提供可靠的流式下载进度。
 *   因此本脚本采用连续分段下载，在目标时长内累计成功下载量计算平均速率。
 *   最后一段请求可能跨过目标时间，实际用时以面板显示为准。
 */

const args = {};
if (typeof $argument !== "undefined" && $argument) {
  $argument.split("&").forEach(item => {
    const index = item.indexOf("=");
    if (index < 0) return;
    const key = decodeURIComponent(item.slice(0, index));
    const value = decodeURIComponent(item.slice(index + 1));
    args[key] = value;
  });
}

const title = args.title || "网速测试";
const testSeconds = Math.max(3, Math.min(60, Number(args.seconds) || 20));
const chunkMB = Math.max(0.25, Math.min(4, Number(args.chunk) || 1));
const timeout = Math.max(1000, Math.min(15000, Number(args.timeout) || 5000));
const chunkBytes = Math.round(chunkMB * 1024 * 1024);
const selectedNode = $environment?.params?.node || "";

function request(options) {
  return new Promise((resolve, reject) => {
    $httpClient.get(options, (error, response, body) => {
      if (error) return reject(error);
      if (!response || response.status < 200 || response.status >= 300) {
        return reject(new Error(`HTTP 状态异常：${response?.status ?? "unknown"}`));
      }
      resolve({ response, body });
    });
  });
}

function headerValue(headers, name) {
  if (!headers) return null;
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
  return key ? Number(headers[key]) : null;
}

function formatNumber(value, digits = 2) {
  return Number(value).toFixed(digits);
}

(async () => {
  let totalBytes = 0;
  let successfulRequests = 0;
  let failedRequests = 0;
  const start = Date.now();
  const deadline = start + testSeconds * 1000;

  const downloadRequest = {
    url: `https://speed.cloudflare.com/__down?bytes=${chunkBytes}`,
    timeout,
    node: selectedNode
  };

  // 至少完成一次下载；之后持续请求，直到达到目标测试时长。
  while (successfulRequests === 0 || Date.now() < deadline) {
    try {
      const result = await request(downloadRequest);
      const contentLength = headerValue(result.response.headers, "content-length");
      // Cloudflare 下载端点按 bytes 参数返回指定大小；优先采用响应头长度。
      const receivedBytes =
        Number.isFinite(contentLength) && contentLength >= 0
          ? contentLength
          : chunkBytes;

      totalBytes += receivedBytes;
      successfulRequests += 1;
    } catch (error) {
      failedRequests += 1;
      console.log(`下载分段失败：${error}`);
      // 请求失败后停止，避免把失败等待时间误当成有效测速结果。
      break;
    }
  }

  const elapsedSeconds = Math.max((Date.now() - start) / 1000, 0.001);
  const speedMBps = totalBytes / 1024 / 1024 / elapsedSeconds;
  const speedMbps = speedMBps * 8;

  // 延迟单独测量，不计入下载测速时间。
  let pingMs = "失败";
  try {
    const pingStart = Date.now();
    await request({
      url: "https://speed.cloudflare.com/__down?bytes=0",
      timeout,
      node: selectedNode
    });
    pingMs = Date.now() - pingStart;
  } catch (error) {
    console.log(`延迟测试失败：${error}`);
  }

  const nodeName =
    $environment?.params?.nodeInfo?.name ||
    selectedNode ||
    "当前策略";

  const message =
    "------------------------------\n" +
    `下行速率：${formatNumber(speedMbps)} Mbps [${formatNumber(speedMBps)} MB/s]\n` +
    `网络延时：${pingMs}${pingMs === "失败" ? "" : "ms"}\n` +
    `目标时长：${testSeconds}s\n` +
    `实际用时：${formatNumber(elapsedSeconds)}s\n` +
    `累计下载：${formatNumber(totalBytes / 1024 / 1024)} MB\n` +
    `成功分段：${successfulRequests} 次\n` +
    (failedRequests ? `失败分段：${failedRequests} 次\n` : "") +
    `测试时间：${new Date().toTimeString().split(" ")[0]}\n` +
    "------------------------------\n" +
    `节点 ➟ ${nodeName}`;

  console.log(message);
  $done({ title, message });
})().catch(error => {
  console.log(`测速脚本错误：${error}`);
  $done({ title, message: `测速失败：${error}` });
});
