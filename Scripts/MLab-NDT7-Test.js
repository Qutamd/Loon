
/**
 * M-Lab NDT7 双向测速测试版
 * 适用于已验证支持 WebSocket 的 Loon JS 环境
 *
 * 功能：
 * 1. Locate API 自动发现测速服务器
 * 2. NDT7 下载测速
 * 3. NDT7 上传测速
 * 4. 统计平均速率、1秒窗口峰值和数据量
 *
 * 注意：
 * NDT7 每个方向独立测试，标准测试最长约10秒。
 */

var finished = false;
var currentWS = null;
var currentTimer = null;
var currentInterval = null;

var env = typeof $environment !== "undefined"
  ? ($environment.params || {})
  : {};

var nodeName = env.node || "未获取";
var TEST_DURATION = 10000;
var MESSAGE_SIZE = 16384;
var SUBPROTOCOL = "net.measurementlab.ndt.v7";

var serverLocation = "未知";
var downloadURL = "";
var uploadURL = "";

var results = {
  download: null,
  upload: null
};

function now() {
  return Date.now();
}

function mbps(bytes, milliseconds) {
  if (!milliseconds || milliseconds <= 0) return 0;
  return bytes * 8 / milliseconds / 1000;
}

function formatSpeed(value) {
  return value.toFixed(2) + " Mbps";
}

function formatBytes(value) {
  if (value >= 1024 * 1024) {
    return (value / 1024 / 1024).toFixed(2) + " MB";
  }
  if (value >= 1024) {
    return (value / 1024).toFixed(2) + " KB";
  }
  return value + " Bytes";
}

function safeClose(ws) {
  try {
    if (ws && ws.readyState < 2) {
      ws.close();
    }
  } catch (e) {}
}

function clearTimers() {
  if (currentTimer) {
    clearTimeout(currentTimer);
    currentTimer = null;
  }

  if (currentInterval) {
    clearInterval(currentInterval);
    currentInterval = null;
  }
}

function finish(title, content) {
  if (finished) return;

  finished = true;
  clearTimers();
  safeClose(currentWS);

  $done({
    title: title,
    content: content
  });
}

function getByteLength(data) {
  if (data instanceof ArrayBuffer) {
    return data.byteLength;
  }

  if (
    typeof ArrayBuffer !== "undefined" &&
    ArrayBuffer.isView &&
    ArrayBuffer.isView(data)
  ) {
    return data.byteLength;
  }

  if (typeof data === "string") {
    return data.length;
  }

  return 0;
}

function parseServerMeasurement(data, result) {
  if (typeof data !== "string") return;

  try {
    var message = JSON.parse(data);

    if (message.AppInfo) {
      var app = message.AppInfo;

      if (typeof app.NumBytes === "number") {
        result.serverBytes = app.NumBytes;
      }

      if (typeof app.ElapsedTime === "number") {
        result.serverElapsed = app.ElapsedTime / 1000;
      }
    }

    if (message.ConnectionInfo) {
      result.connectionInfo = message.ConnectionInfo;
    }
  } catch (e) {}
}

function createResult() {
  return {
    bytes: 0,
    messages: 0,
    startTime: 0,
    endTime: 0,
    serverBytes: 0,
    serverElapsed: 0,
    peakMbps: 0,
    secondBuckets: {},
    connectionInfo: null,
    error: ""
  };
}

function recordSecond(result, bytes) {
  var second = Math.floor(
    (now() - result.startTime) / 1000
  );

  if (!result.secondBuckets[second]) {
    result.secondBuckets[second] = 0;
  }

  result.secondBuckets[second] += bytes;

  var speed = mbps(
    result.secondBuckets[second],
    1000
  );

  if (speed > result.peakMbps) {
    result.peakMbps = speed;
  }
}

function calculatePeak(result) {
  var peak = 0;

  Object.keys(result.secondBuckets).forEach(function (key) {
    var value = result.secondBuckets[key];

    if (value > peak) {
      peak = value;
    }
  });

  return peak * 8 / 1000000;
}

// Locate API：查询最近的 NDT7 服务器
function discoverServer() {
  if (typeof WebSocket === "undefined") {
    finish(
      "WebSocket 不可用",
      "当前运行环境没有发现 WebSocket 对象。"
    );
    return;
  }

  var request = {
    url: "https://locate.measurementlab.net/v2/nearest/ndt/ndt7",
    timeout: 15000,
    headers: {
      "Accept": "application/json"
    }
  };

  // 仅 Locate HTTP 请求显式指定节点。
  if (env.node) {
    request.node = env.node;
  }

  $httpClient.get(request, function (error, response, data) {
    if (finished) return;

    if (
      error ||
      !response ||
      response.status !== 200
    ) {
      finish(
        "M-Lab 服务器查询失败",
        "HTTP 状态：" +
        (response ? response.status : "无响应") +
        "\n错误：" + String(error || "未知")
      );
      return;
    }

    try {
      var json = JSON.parse(data);
      var list = json.results || [];

      if (!list.length) {
        finish(
          "没有可用服务器",
          "Locate API 没有返回 NDT7 服务器。"
        );
        return;
      }

      var item = list[0];
      var urls = item.urls || {};

      Object.keys(urls).forEach(function (key) {
        if (key.indexOf("/ndt/v7/download") !== -1) {
          downloadURL = urls[key];
        }

        if (key.indexOf("/ndt/v7/upload") !== -1) {
          uploadURL = urls[key];
        }
      });

      if (!downloadURL || !uploadURL) {
        finish(
          "NDT7 地址不完整",
          "服务器没有同时返回下载和上传地址。"
        );
        return;
      }

      serverLocation = item.location
        ? (item.location.city || "未知") +
          ", " +
          (item.location.country || "未知")
        : (item.machine || "未知");

      runDownload();

    } catch (e) {
      finish(
        "服务器数据解析失败",
        String(e)
      );
    }
  });
}

// 下载测速
function runDownload() {
  var result = createResult();
  results.download = result;

  var ws;

  try {
    ws = new WebSocket(
      downloadURL,
      SUBPROTOCOL
    );

    currentWS = ws;

    try {
      ws.binaryType = "arraybuffer";
    } catch (e) {}

    var completed = false;

    function completeDownload(reason) {
      if (completed || finished) return;
      completed = true;

      clearTimers();

      result.endTime = now();
      result.error = reason || "";

      safeClose(ws);

      var elapsed = result.endTime - result.startTime;

      result.averageMbps = mbps(
        result.bytes,
        elapsed
      );

      result.peakMbps = calculatePeak(result);

      setTimeout(function () {
        if (!finished) {
          runUpload();
        }
      }, 300);
    }

    ws.onopen = function () {
      result.startTime = now();

      currentTimer = setTimeout(function () {
        completeDownload("达到测试时长");
      }, TEST_DURATION);
    };

    ws.onmessage = function (event) {
      if (completed || finished) return;

      result.messages++;

      var size = getByteLength(event.data);

      if (size > 0) {
        result.bytes += size;
        recordSecond(result, size);
      } else {
        parseServerMeasurement(event.data, result);
      }
    };

    ws.onerror = function () {
      completeDownload("WebSocket 下载错误");
    };

    ws.onclose = function () {
      completeDownload("服务器关闭下载连接");
    };

  } catch (e) {
    finish(
      "M-Lab 下载连接失败",
      String(e)
    );
  }
}

// 上传测速
function runUpload() {
  var result = createResult();
  results.upload = result;

  var ws;

  try {
    ws = new WebSocket(
      uploadURL,
      SUBPROTOCOL
    );

    currentWS = ws;

    try {
      ws.binaryType = "arraybuffer";
    } catch (e) {}

    var completed = false;
    var uploadBuffer = new Uint8Array(MESSAGE_SIZE);

    // 初始化二进制数据，避免每次发送重新分配内存
    for (var i = 0; i < uploadBuffer.length; i++) {
      uploadBuffer[i] = Math.floor(Math.random() * 256);
    }

    function completeUpload(reason) {
      if (completed || finished) return;
      completed = true;

      clearTimers();

      result.endTime = now();
      result.error = reason || "";

      safeClose(ws);

      var elapsed = result.endTime - result.startTime;

      result.clientAverageMbps = mbps(
        result.bytes,
        elapsed
      );

      result.serverAverageMbps = result.serverElapsed > 0
        ? mbps(result.serverBytes, result.serverElapsed)
        : 0;

      result.peakMbps = calculatePeak(result);

      showResults();
    }

    ws.onopen = function () {
      result.startTime = now();

      currentTimer = setTimeout(function () {
        completeUpload("达到测试时长");
      }, TEST_DURATION);

      // 持续发送二进制消息。
      // 限制 bufferedAmount，避免无限堆积数据。
      currentInterval = setInterval(function () {
        if (completed || finished) return;

        if (ws.readyState !== 1) {
          completeUpload("上传连接已关闭");
          return;
        }

        if (now() - result.startTime >= TEST_DURATION) {
          completeUpload("达到测试时长");
          return;
        }

        if (ws.bufferedAmount > 1024 * 1024) {
          return;
        }

        try {
          ws.send(uploadBuffer.buffer);

          result.bytes += uploadBuffer.byteLength;

          recordSecond(
            result,
            uploadBuffer.byteLength
          );

        } catch (e) {
          completeUpload("发送数据失败：" + String(e));
        }

      }, 1);
    };

    ws.onmessage = function (event) {
      if (completed || finished) return;

      result.messages++;

      // 上传期间，服务器通常通过文本消息
      // 返回 AppInfo.NumBytes 等测量数据。
      parseServerMeasurement(event.data, result);
    };

    ws.onerror = function () {
      completeUpload("WebSocket 上传错误");
    };

    ws.onclose = function () {
      completeUpload("服务器关闭上传连接");
    };

  } catch (e) {
    finish(
      "M-Lab 上传连接失败",
      String(e)
    );
  }
}

// 输出完整测速结果
function showResults() {
  if (finished) return;

  var d = results.download;
  var u = results.upload;

  if (!d || !u) {
    finish(
      "M-Lab 测速未完成",
      "下载或上传测试结果缺失。"
    );
    return;
  }

  var uploadSpeed = u.serverAverageMbps > 0
    ? u.serverAverageMbps
    : u.clientAverageMbps;

  var uploadSource = u.serverAverageMbps > 0
    ? "服务器 AppInfo"
    : "客户端发送数据估算（非服务器确认吞吐量）";

  var content =
    "测速平台：M-Lab NDT7" +
    "\n服务器位置：" + serverLocation +
    "\n当前入口节点：" + nodeName +

    "\n\n【下载测速】" +
    "\n平均速度：" + formatSpeed(d.averageMbps) +
    "\n1秒窗口峰值：" + formatSpeed(d.peakMbps) +
    "\n接收数据：" + formatBytes(d.bytes) +
    "\n消息数量：" + d.messages +
    "\n测试耗时：" +
      ((d.endTime - d.startTime) / 1000).toFixed(2) + " 秒" +

    "\n\n【上传测速】" +
    "\n平均速度：" + formatSpeed(uploadSpeed) +
    "\n1秒窗口峰值估算：" + formatSpeed(u.peakMbps) +
    "\n客户端发送数据：" + formatBytes(u.bytes) +
    "\n服务器统计数据：" +
      formatBytes(u.serverBytes) +
    "\n消息数量：" + u.messages +
    "\n测试耗时：" +
      ((u.endTime - u.startTime) / 1000).toFixed(2) + " 秒" +
    "\n上传统计依据：" + uploadSource +

    "\n\n说明：上传客户端发送量不等于服务器确认接收量。" +
    "\n峰值为本地1秒窗口估算，不代表TCP层瞬时峰值。";

  finish(
    "M-Lab NDT7 双向测速完成",
    content
  );
}

// 总超时保护
currentTimer = setTimeout(function () {
  finish(
    "M-Lab 测速超时",
    "测试未能在规定时间内完成。" +
    "\n请检查 WebSocket 连接和当前代理节点。"
  );
}, 35000);

// 开始
discoverServer();
