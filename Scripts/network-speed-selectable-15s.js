/*
 * Loon 多平台节点测速
 * 默认：15 秒，4 线程
 *
 * 可选平台：
 * cloudflare
 * librespeed-sg
 * librespeed-jp
 * librespeed-eu
 * librespeed-us
 *
 * 参数示例：
 * platform=cloudflare&seconds=15&threads=4
 */

const args = parseArgs(
  typeof $argument !== "undefined" ? $argument : ""
);

const seconds = clampInt(args.seconds, 15, 5, 60);
const threads = clampInt(args.threads, 4, 1, 8);
const platform = (args.platform || "cloudflare").toLowerCase();

const PLATFORMS = {
  cloudflare: {
    name: "Cloudflare",
    makeUrl: () =>
      `https://speed.cloudflare.com/__down?bytes=1048576&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.cloudflare.com/__down?bytes=1&rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-sg": {
    name: "LibreSpeed Singapore",
    makeUrl: () =>
      `https://speedtest.dsgroupmedia.com/backend/garbage.php?ckSize=1&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speedtest.dsgroupmedia.com/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-jp": {
    name: "LibreSpeed Tokyo",
    makeUrl: () =>
      `https://librespeed.a573.net/backend/garbage.php?ckSize=1&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://librespeed.a573.net/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-eu": {
    name: "LibreSpeed Europe",
    makeUrl: () =>
      `https://de4.backend.librespeed.org/garbage.php?ckSize=1&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://de4.backend.librespeed.org/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-us": {
    name: "LibreSpeed USA",
    makeUrl: () =>
      `https://speed.riverside.rocks/garbage.php?ckSize=1&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.riverside.rocks/empty.php?rand=${Date.now()}_${Math.random()}`
  }
};

function parseArgs(raw) {
  const result = {};

  String(raw || "").split("&").forEach(item => {
    const index = item.indexOf("=");

    if (index > 0) {
      result[decodeURIComponent(item.slice(0, index))] =
        decodeURIComponent(item.slice(index + 1));
    }
  });

  return result;
}

function clampInt(value, fallback, min, max) {
  const number = parseInt(value, 10);

  return Number.isFinite(number)
    ? Math.max(min, Math.min(max, number))
    : fallback;
}

function requestDownload(url, nodeName) {
  return new Promise((resolve, reject) => {
    const request = {
      url: url,
      timeout: 8000
    };

    if (nodeName) request.node = nodeName;

    $httpClient.get(request, (error, response, body) => {
      if (error) return reject(error);

      if (
        !response ||
        response.statusCode < 200 ||
        response.statusCode >= 300
      ) {
        return reject(
          new Error(`HTTP ${response ? response.statusCode : "无响应"}`)
        );
      }

      let bytes = 0;
      const headers = response.headers || {};

      const key = Object.keys(headers).find(
        item => item.toLowerCase() === "content-length"
      );

      if (key) {
        bytes = Number(headers[key]) || 0;
      }

      if (!bytes && body != null) {
        bytes = typeof body === "string" ? body.length : 0;
      }

      if (!bytes) {
        return reject(new Error("无法获取下载数据量"));
      }

      resolve(bytes);
    });
  });
}

function requestPing(url, nodeName) {
  return new Promise((resolve, reject) => {
    const request = {
      url: url,
      timeout: 8000
    };

    if (nodeName) request.node = nodeName;

    const start = Date.now();

    $httpClient.get(request, (error, response) => {
      if (error) return reject(error);

      if (
        !response ||
        response.statusCode < 200 ||
        response.statusCode >= 400
      ) {
        return reject(new Error("延迟请求失败"));
      }

      resolve(Date.now() - start);
    });
  });
}

function formatSpeed(speed) {
  if (speed >= 1024 * 1024) {
    return `${(speed / 1024 / 1024).toFixed(2)} MB/s`;
  }

  return `${(speed / 1024).toFixed(1)} KB/s`;
}

function finish(title, content) {
  $done({
    title: title,
    message: content,
    content: content
  });
}

(async () => {
  const selected = PLATFORMS[platform];

  if (!selected) {
    finish(
      "节点网速测试",
      "不支持的平台：" + platform +
      "\n可选平台：\n" +
      Object.keys(PLATFORMS).join("\n")
    );
    return;
  }

  const env =
    typeof $environment !== "undefined"
      ? $environment
      : {};

  const nodeName =
    (env.params && env.params.node) || "";

  const nodeDisplay = nodeName || "当前策略";

  const start = Date.now();
  const deadline = start + seconds * 1000;

  let totalBytes = 0;
  let completed = 0;
  let failed = 0;

  async function worker() {
    while (Date.now() < deadline) {
      try {
        const bytes = await requestDownload(
          selected.makeUrl(),
          nodeName
        );

        totalBytes += bytes;
        completed++;
      } catch (error) {
        failed++;

        await new Promise(resolve =>
          setTimeout(resolve, 250)
        );
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: threads },
      () => worker()
    )
  );

  const elapsed = Math.max(
    (Date.now() - start) / 1000,
    0.001
  );

  const averageSpeed = totalBytes / elapsed;

  let pingText = "失败";

  try {
    const ping = await requestPing(
      selected.pingUrl(),
      nodeName
    );

    pingText = `${ping} ms`;
  } catch (error) {
    pingText = "失败";
  }

  const content =
    `测速平台：${selected.name}\n` +
    `下载平均速度：${formatSpeed(averageSpeed)}\n` +
    `下载带宽：${(
      averageSpeed * 8 / 1000000
    ).toFixed(2)} Mbps\n` +
    `目标时长：${seconds} 秒\n` +
    `实际耗时：${elapsed.toFixed(2)} 秒\n` +
    `并发线程：${threads}\n` +
    `累计下载：${(
      totalBytes / 1024 / 1024
    ).toFixed(2)} MB\n` +
    `成功请求：${completed}\n` +
    `失败请求：${failed}\n` +
    `HTTP 延迟：${pingText}\n` +
    `节点：${nodeDisplay}`;

  finish(
    args.title || "节点网速测试",
    content
  );

})().catch(error => {
  finish(
    "节点网速测试失败",
    String(error && error.message ? error.message : error)
  );
});
