/*
 * Loon 节点测速 Pro
 * 作者：Qutamd
 *
 * 功能：
 * 1. 固定测试时长 / 固定下载量
 * 2. 下载 / 上传 / 双向测速
 * 3. 单线程 / 2线程 / 4线程 / 8线程
 * 4. 平均速度、最高峰值、累计流量、实际耗时
 *
 * 注意：
 * Cloudflare 支持下载和上传。
 * LibreSpeed 选项目前只用于下载测试。
 */

const CONFIG = {
  cloudflare: {
    name: "Cloudflare",
    download: true,
    upload: true,
    downloadUrl: bytes =>
      `https://speed.cloudflare.com/__down?bytes=${bytes}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.cloudflare.com/__down?bytes=1&rand=${Date.now()}_${Math.random()}`,
    uploadUrl: "https://speed.cloudflare.com/__up"
  },

  "librespeed-sg": {
    name: "LibreSpeed（新加坡）",
    download: true,
    upload: false,
    downloadUrl: bytes =>
      `https://speedtest.dsgroupmedia.com/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speedtest.dsgroupmedia.com/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-jp": {
    name: "LibreSpeed（日本）",
    download: true,
    upload: false,
    downloadUrl: bytes =>
      `https://librespeed.a573.net/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://librespeed.a573.net/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-eu": {
    name: "LibreSpeed（欧洲）",
    download: true,
    upload: false,
    downloadUrl: bytes =>
      `https://de4.backend.librespeed.org/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://de4.backend.librespeed.org/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-us": {
    name: "LibreSpeed（美国）",
    download: true,
    upload: false,
    downloadUrl: bytes =>
      `https://speed.riverside.rocks/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.riverside.rocks/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  }
};

const args = typeof $argument === "object" && $argument
  ? $argument
  : {};

const platform = String(args.platform || "cloudflare");
const mode = String(args.mode || "time");
const direction = String(args.direction || "download");

const seconds = clamp(args.seconds, 15, [5, 10, 15, 20, 30]);
const mb = clamp(args.mb, 4, [4, 10, 20, 50, 100]);
const threads = clamp(args.threads, 1, [1, 2, 4, 8]);

const CHUNK = 1024 * 1024;
const UPLOAD_CHUNK = 256 * 1024;
const selected = CONFIG[platform];

const env = typeof $environment !== "undefined"
  ? $environment
  : {};

const nodeName =
  env.params && env.params.node
    ? env.params.node
    : "";

function clamp(value, fallback, allowed) {
  const n = Number(value);
  return allowed.includes(n) ? n : fallback;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) {
    return (bytes / 1024 / 1024).toFixed(2) + " MB";
  }
  return (bytes / 1024).toFixed(1) + " KB";
}

function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond)) return "0 KB/s";

  if (bytesPerSecond >= 1024 * 1024) {
    return (bytesPerSecond / 1024 / 1024).toFixed(2) + " MB/s";
  }

  return (bytesPerSecond / 1024).toFixed(1) + " KB/s";
}

function formatMbps(bytesPerSecond) {
  return (bytesPerSecond * 8 / 1000000).toFixed(2) + " Mbps";
}

function finish(title, message) {
  $done({
    title: title,
    message: message,
    content: message
  });
}

function getRequestOptions(url, method, body) {
  const request = {
    url: url,
    timeout: 15000
  };

  if (nodeName) request.node = nodeName;

  if (method === "POST") {
    request.headers = {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-cache"
    };
    request.body = body;
  }

  return request;
}

function httpRequest(url, method, body) {
  return new Promise((resolve, reject) => {
    const options = getRequestOptions(url, method, body);
    const start = Date.now();

    const callback = (error, response, responseBody) => {
      const elapsed = Math.max(Date.now() - start, 1);

      if (error) {
        reject(error);
        return;
      }

      if (
        !response ||
        response.statusCode < 200 ||
        response.statusCode >= 300
      ) {
        reject(new Error(
          "HTTP " + (response ? response.statusCode : "无响应")
        ));
        return;
      }

      let received = 0;
      const headers = response.headers || {};

      const lengthKey = Object.keys(headers).find(
        key => key.toLowerCase() === "content-length"
      );

      if (lengthKey) {
        received = Number(headers[lengthKey]) || 0;
      }

      if (!received && typeof responseBody === "string") {
        received = responseBody.length;
      }

      resolve({
        elapsed: elapsed,
        received: received
      });
    };

    if (method === "POST") {
      $httpClient.post(options, callback);
    } else {
      $httpClient.get(options, callback);
    }
  });
}

async function measurePing() {
  const start = Date.now();
  await httpRequest(selected.pingUrl(), "GET");
  return Date.now() - start;
}

function createPayload(bytes) {
  return "A".repeat(bytes);
}

/*
 * 记录每次请求速度。
 * 峰值按单次请求传输速率统计，
 * 不是把整个测试期间的平均速度冒充峰值。
 */
function updateResult(result, bytes, elapsed) {
  if (bytes <= 0 || elapsed <= 0) return;

  result.totalBytes += bytes;
  result.peak = Math.max(
    result.peak,
    bytes / (elapsed / 1000)
  );
  result.completed++;
}

async function runTimedTest(type) {
  const result = {
    totalBytes: 0,
    peak: 0,
    completed: 0,
    failed: 0
  };

  const start = Date.now();
  const deadline = start + seconds * 1000;

  async function worker() {
    while (Date.now() < deadline) {
      try {
        let response;

        if (type === "download") {
          response = await httpRequest(
            selected.downloadUrl(CHUNK),
            "GET"
          );

          updateResult(
            result,
            response.received || CHUNK,
            response.elapsed
          );
        } else {
          const payload = createPayload(UPLOAD_CHUNK);

          response = await httpRequest(
            selected.uploadUrl,
            "POST",
            payload
          );

          updateResult(
            result,
            UPLOAD_CHUNK,
            response.elapsed
          );
        }
      } catch (e) {
        result.failed++;
        await sleep(200);
      }
    }
  }

  await Promise.all(
    Array.from({ length: threads }, () => worker())
  );

  result.elapsed = (Date.now() - start) / 1000;
  return result;
}

async function runFixedTest(type) {
  const result = {
    totalBytes: 0,
    peak: 0,
    completed: 0,
    failed: 0
  };

  const targetBytes = mb * 1024 * 1024;
  let remaining = targetBytes;

  const start = Date.now();

  async function worker() {
    while (remaining > 0) {
      /*
       * 在 await 之前分配任务，
       * 避免多线程重复领取同一段下载量。
       */
      const amount = Math.min(
        type === "download" ? CHUNK : UPLOAD_CHUNK,
        remaining
      );

      if (amount <= 0) return;

      remaining -= amount;

      try {
        let response;

        if (type === "download") {
          response = await httpRequest(
            selected.downloadUrl(amount),
            "GET"
          );

          updateResult(
            result,
            response.received || amount,
            response.elapsed
          );
        } else {
          const payload = createPayload(amount);

          response = await httpRequest(
            selected.uploadUrl,
            "POST",
            payload
          );

          updateResult(
            result,
            amount,
            response.elapsed
          );
        }
      } catch (e) {
        result.failed++;
      }
    }
  }

  await Promise.all(
    Array.from({ length: threads }, () => worker())
  );

  result.elapsed = (Date.now() - start) / 1000;
  return result;
}

async function runDirection(type) {
  if (mode === "size") {
    return await runFixedTest(type);
  }
  return await runTimedTest(type);
}

function resultText(label, result) {
  const average = result.totalBytes /
    Math.max(result.elapsed, 0.001);

  return (
    `${label}平均速度：${formatSpeed(average)}\n` +
    `${label}平均带宽：${formatMbps(average)}\n` +
    `${label}最高峰值：${formatSpeed(result.peak)}\n` +
    `${label}累计数据：${formatBytes(result.totalBytes)}\n` +
    `${label}测试耗时：${result.elapsed.toFixed(2)} 秒\n` +
    `${label}成功请求：${result.completed}\n` +
    `${label}失败请求：${result.failed}\n`
  );
}

(async () => {
  if (!selected) {
    finish("测速失败", "不支持的测速平台：" + platform);
    return;
  }

  if (
    (direction === "upload" || direction === "both") &&
    !selected.upload
  ) {
    finish(
      "暂不支持上传",
      selected.name + " 当前只配置了下载接口。\n" +
      "请切换到 Cloudflare 进行上传测速。"
    );
    return;
  }

  if (
    direction !== "download" &&
    direction !== "upload" &&
    direction !== "both"
  ) {
    finish("测速失败", "不支持的测速方向。");
    return;
  }

  let pingText = "失败";

  try {
    pingText = (await measurePing()) + " ms";
  } catch (e) {}

  let downloadResult = null;
  let uploadResult = null;

  if (direction === "download" || direction === "both") {
    downloadResult = await runDirection("download");
  }

  if (direction === "upload" || direction === "both") {
    uploadResult = await runDirection("upload");
  }

  let output =
    `测速平台：${selected.name}\n` +
    `测速模式：${mode === "size" ? "固定下载量" : "固定时长"}\n` +
    `测速方向：${
      direction === "both"
        ? "双向"
        : direction === "upload"
          ? "上传"
          : "下载"
    }\n` +
    `并发线程：${threads === 1 ? "单线程" : threads + " 线程"}\n` +
    `HTTP 延迟：${pingText}\n` +
    `节点：${nodeName || "当前策略"}\n` +
    `------------------------------\n`;

  if (mode === "time") {
    output += `目标时长：${seconds} 秒\n`;
  } else {
    output += `目标数据量：${mb} MB\n`;
  }

  output += `------------------------------\n`;

  if (downloadResult) {
    output += resultText("下载", downloadResult);
    output += `------------------------------\n`;
  }

  if (uploadResult) {
    output += resultText("上传", uploadResult);
    output += `------------------------------\n`;
  }

  output += `测试时间：${new Date().toLocaleString()}`;

  finish("节点测速 Pro", output);

})().catch(error => {
  finish(
    "节点测速失败",
    String(error && error.message ? error.message : error)
  );
});
