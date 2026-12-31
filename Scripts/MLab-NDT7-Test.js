/**
 * M-Lab NDT7 双向测速正式版
 *
 * 下载：统计客户端实际收到的二进制数据
 * 上传：递归调度持续发送，避免旧版 setInterval(1) 发送异常
 * 服务端统计：优先 AppInfo.NumBytes，其次 TCPInfo.BytesReceived
 *
 * 注意：
 * - TCPInfo.BytesReceived 是 TCP 层数据，包含协议开销。
 * - 客户端 send() 统计的是提交给 WebSocket 的数据，不等于服务端确认量。
 */

var env = typeof $environment !== "undefined"
  ? ($environment.params || {})
  : {};

var NODE_NAME = env.node || "未获取";
var TEST_DURATION = 10000;
var MESSAGE_SIZE = 16384;
var SUBPROTOCOL = "net.measurementlab.ndt.v7";

// 上传缓冲区达到该值时暂停发送，避免无限堆积。
var MAX_BUFFERED = 256 * 1024;

// 每次发送后稍作让步，避免紧密循环占满脚本运行线程。
var SEND_INTERVAL = 1;

var downloadURL = "";
var uploadURL = "";
var serverLocation = "未知";

var downloadResult = null;
var uploadResult = null;

var currentWS = null;
var globalTimer = null;
var finished = false;
var logs = [];

function log(tag, data) {
  var line = "[" +
    new Date().toISOString().substr(11, 12) +
    "] " + tag;

  if (data !== undefined) {
    try {
      line += " " + (
        typeof data === "string"
          ? data
          : JSON.stringify(data)
      );
    } catch (e) {}
  }

  logs.push(line);

  // 保留关键日志，避免服务端采样消息挤掉发送状态。
  if (logs.length > 45) {
    logs.shift();
  }
}

function formatBytes(bytes) {
  bytes = Number(bytes) || 0;

  if (bytes >= 1048576) {
    return (bytes / 1048576).toFixed(2) + " MB";
  }

  if (bytes >= 1024) {
    return (bytes / 1024).toFixed(2) + " KB";
  }

  return bytes.toFixed(0) + " Bytes";
}

function formatSpeed(value) {
  return (Number(value) || 0).toFixed(2) + " Mbps";
}

function speed(bytes, milliseconds) {
  if (!milliseconds || milliseconds <= 0) return 0;
  return bytes * 8 / milliseconds / 1000;
}

function createResult() {
  return {
    bytes: 0,
    messages: 0,
    startTime: 0,
    endTime: 0,

    // AppInfo：应用层统计
    appBytes: null,
    appElapsed: 0,

    // TCPInfo：服务端 TCP 层统计
    tcpBytes: null,
    tcpElapsed: 0,

    peakMbps: 0,
    secondBuckets: {},
    error: ""
  };
}

function recordSecond(result, bytes) {
  var second = Math.floor(
    (Date.now() - result.startTime) / 1000
  );

  if (!result.secondBuckets[second]) {
    result.secondBuckets[second] = 0;
  }

  result.secondBuckets[second] += bytes;
}

function calculatePeak(result) {
  var peak = 0;

  Object.keys(result.secondBuckets).forEach(function (key) {
    if (result.secondBuckets[key] > peak) {
      peak = result.secondBuckets[key];
    }
  });

  return peak * 8 / 1000000;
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

function safeClose(ws) {
  try {
    if (ws && ws.readyState < 2) {
      ws.close();
    }
  } catch (e) {}
}

function finish(title, content) {
  if (finished) return;

  finished = true;

  if (globalTimer) {
    clearTimeout(globalTimer);
    globalTimer = null;
  }

  safeClose(currentWS);

  $done({
    title: title,
    content: content +
      "\n\n========== 测速日志 ==========\n" +
      logs.join("\n")
  });
}

/**
 * 解析 NDT7 服务端 JSON 测量消息。
 *
 * AppInfo.NumBytes：应用层字节数。
 * TCPInfo.BytesReceived：服务端收到的客户端上传方向 TCP 字节数。
 *
 * 注意 BytesAcked 是服务端发往客户端方向，不作为上传统计。
 */
function parseServerMessage(data, result, direction) {
  if (typeof data !== "string") return;

  try {
    var json = JSON.parse(data);

    if (json.AppInfo) {
      if (typeof json.AppInfo.NumBytes === "number") {
        result.appBytes = json.AppInfo.NumBytes;
      }

      if (typeof json.AppInfo.ElapsedTime === "number") {
        // NDT7 的 ElapsedTime 单位为微秒，换算为毫秒。
        result.appElapsed = json.AppInfo.ElapsedTime / 1000;
      }
    }

    if (json.TCPInfo) {
      var tcp = json.TCPInfo;

      if (typeof tcp.BytesReceived === "number") {
        result.tcpBytes = tcp.BytesReceived;
      }

      if (typeof tcp.ElapsedTime === "number") {
        // TCPInfo.ElapsedTime 同样为微秒。
        result.tcpElapsed = tcp.ElapsedTime / 1000;
      }
    }

    result.messages++;

    // 只保留少量采样摘要，防止日志过量。
    if (
      direction === "上传" &&
      result.messages <= 3
    ) {
      log("上传服务端采样", {
        AppInfoBytes: result.appBytes,
        TCPBytesReceived: result.tcpBytes,
        TCPElapsedMs: result.tcpElapsed
      });
    }

  } catch (e) {
    log(direction + " JSON 解析异常", String(e));
  }
}

/**
 * 查询最近的 NDT7 测速服务器。
 */
function discoverServer() {
  if (typeof WebSocket === "undefined") {
    finish(
      "WebSocket 不可用",
      "当前 Loon 脚本环境没有发现 WebSocket 对象。"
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

  if (env.node) {
    request.node = env.node;
  }

  log("服务器查询开始", {
    node: NODE_NAME
  });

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

      serverLocation = item.location
        ? (
            (item.location.city || "未知") +
            ", " +
            (item.location.country || "未知")
          )
        : (item.machine || "未知");

      log("服务器已选择", {
        location: serverLocation,
        machine: item.machine || null
      });

      if (!downloadURL || !uploadURL) {
        finish(
          "NDT7 地址不完整",
          "服务器没有同时返回下载和上传地址。"
        );
        return;
      }

      runDownload();

    } catch (e) {
      finish(
        "服务器数据解析失败",
        String(e)
      );
    }
  });
}

/**
 * 下载测速。
 */
function runDownload() {
  var result = createResult();
  downloadResult = result;

  var ws;
  var completed = false;
  var durationTimer = null;

  function completeDownload(reason) {
    if (completed || finished) return;

    completed = true;

    if (durationTimer) {
      clearTimeout(durationTimer);
    }

    result.endTime = Date.now();
    result.error = reason || "";

    result.averageMbps = speed(
      result.bytes,
      result.endTime - result.startTime
    );

    result.peakMbps = calculatePeak(result);

    log("下载完成", {
      bytes: result.bytes,
      messages: result.messages,
      reason: reason
    });

    safeClose(ws);

    setTimeout(function () {
      if (!finished) runUpload();
    }, 300);
  }

  try {
    ws = new WebSocket(downloadURL, SUBPROTOCOL);
    currentWS = ws;

    try {
      ws.binaryType = "arraybuffer";
    } catch (e) {}

    ws.onopen = function () {
      result.startTime = Date.now();

      log("下载连接成功", {
        protocol: ws.protocol || ""
      });

      durationTimer = setTimeout(function () {
        completeDownload("达到测试时长");
      }, TEST_DURATION);
    };

    ws.onmessage = function (event) {
      if (completed || finished) return;

      var size = getByteLength(event.data);

      if (size > 0) {
        result.bytes += size;
        recordSecond(result, size);
      } else if (typeof event.data === "string") {
        parseServerMessage(event.data, result, "下载");
      }

      result.messages++;
    };

    ws.onerror = function () {
      log("下载 WebSocket 错误");
      completeDownload("WebSocket 下载错误");
    };

    ws.onclose = function (event) {
      log("下载连接关闭", {
        code: event ? event.code : null,
        reason: event ? event.reason : null
      });

      completeDownload("服务器关闭下载连接");
    };

  } catch (e) {
    finish("M-Lab 下载连接失败", String(e));
  }
}

/**
 * 上传测速。
 *
 * 核心修复：
 * 不使用 setInterval(1)。
 * 使用递归 setTimeout 调度，每次发送后重新安排下一次发送。
 * 当 bufferedAmount 过高时短暂等待，缓冲下降后继续。
 */
function runUpload() {
  var result = createResult();
  uploadResult = result;

  var ws;
  var completed = false;
  var sendTimer = null;
  var durationTimer = null;
  var statusTimer = null;

  var uploadBuffer = new Uint8Array(MESSAGE_SIZE);

  // 生成随机二进制数据。
  for (var i = 0; i < uploadBuffer.length; i++) {
    uploadBuffer[i] = Math.floor(Math.random() * 256);
  }

  var sendCalls = 0;
  var pauseCount = 0;

  function stopTimers() {
    if (sendTimer) clearTimeout(sendTimer);
    if (durationTimer) clearTimeout(durationTimer);
    if (statusTimer) clearInterval(statusTimer);

    sendTimer = null;
    durationTimer = null;
    statusTimer = null;
  }

  function completeUpload(reason) {
    if (completed || finished) return;

    completed = true;
    stopTimers();

    result.endTime = Date.now();
    result.error = reason || "";

    result.peakMbps = calculatePeak(result);

    // AppInfo 有效时优先使用应用层数据。
    if (
      result.appBytes !== null &&
      result.appElapsed > 0
    ) {
      result.serverBytes = result.appBytes;
      result.serverElapsed = result.appElapsed;
      result.serverSource = "NDT7 AppInfo 应用层统计";
    } else if (
      result.tcpBytes !== null &&
      result.tcpElapsed > 0
    ) {
      result.serverBytes = result.tcpBytes;
      result.serverElapsed = result.tcpElapsed;
      result.serverSource = "TCPInfo.BytesReceived TCP 层统计";
    } else {
      result.serverBytes = 0;
      result.serverElapsed = 0;
      result.serverSource = "服务端未返回有效字节统计";
    }

    result.serverAverageMbps = speed(
      result.serverBytes,
      result.serverElapsed
    );

    result.clientAverageMbps = speed(
      result.bytes,
      result.endTime - result.startTime
    );

    log("上传完成", {
      reason: reason,
      sendCalls: sendCalls,
      clientBytes: result.bytes,
      serverBytes: result.serverBytes,
      serverSource: result.serverSource,
      tcpBytes: result.tcpBytes,
      appBytes: result.appBytes,
      pauseCount: pauseCount
    });

    safeClose(ws);
    showResults();
  }

  /**
   * 持续发送循环。
   */
  function sendNext() {
    if (completed || finished) return;

    if (ws.readyState !== 1) {
      completeUpload("上传连接已关闭");
      return;
    }

    var elapsed = Date.now() - result.startTime;

    if (elapsed >= TEST_DURATION) {
      completeUpload("达到测试时长");
      return;
    }

    var buffered = 0;

    try {
      buffered = Number(ws.bufferedAmount) || 0;
    } catch (e) {}

    // 发送队列过大时暂停，稍后继续。
    if (buffered >= MAX_BUFFERED) {
      pauseCount++;

      sendTimer = setTimeout(
        sendNext,
        10
      );

      return;
    }

    try {
      ws.send(uploadBuffer.buffer);

      sendCalls++;

      result.bytes += uploadBuffer.byteLength;

      recordSecond(
        result,
        uploadBuffer.byteLength
      );

      // 只在开始阶段记录发送状态，避免刷屏。
      if (
        sendCalls === 1 ||
        sendCalls === 10 ||
        sendCalls === 100
      ) {
        log("上传发送进度", {
          sendCalls: sendCalls,
          clientBytes: result.bytes,
          bufferedAmount: buffered
        });
      }

    } catch (e) {
      log("上传 send 异常", String(e));
      completeUpload("发送数据失败：" + String(e));
      return;
    }

    // 递归调度下一次发送。
    sendTimer = setTimeout(
      sendNext,
      SEND_INTERVAL
    );
  }

  try {
    ws = new WebSocket(uploadURL, SUBPROTOCOL);
    currentWS = ws;

    try {
      ws.binaryType = "arraybuffer";
    } catch (e) {}

    ws.onopen = function () {
      result.startTime = Date.now();

      log("上传连接成功", {
        protocol: ws.protocol || "",
        messageSize: MESSAGE_SIZE
      });

      // 上传开始后立即启动发送循环。
      sendNext();

      durationTimer = setTimeout(function () {
        completeUpload("达到测试时长");
      }, TEST_DURATION);

      // 每秒记录一次状态，不再逐条打印服务端原始 JSON。
      statusTimer = setInterval(function () {
        if (completed || finished) return;

        log("上传状态", {
          sendCalls: sendCalls,
          clientBytes: result.bytes,
          serverTCPBytes: result.tcpBytes,
          serverAppBytes: result.appBytes,
          bufferedAmount: ws.bufferedAmount,
          pauseCount: pauseCount
        });
      }, 1000);
    };

    ws.onmessage = function (event) {
      if (completed || finished) return;

      if (typeof event.data === "string") {
        parseServerMessage(
          event.data,
          result,
          "上传"
        );
      } else {
        // NDT7 上传阶段服务器不应发送大量二进制数据。
        log("上传阶段收到非文本消息", {
          bytes: getByteLength(event.data)
        });
      }
    };

    ws.onerror = function () {
      log("上传 WebSocket 错误", {
        readyState: ws.readyState,
        bufferedAmount: ws.bufferedAmount
      });

      completeUpload("WebSocket 上传错误");
    };

    ws.onclose = function (event) {
      log("上传连接关闭", {
        code: event ? event.code : null,
        reason: event ? event.reason : null,
        wasClean: event ? event.wasClean : null
      });

      completeUpload("服务器关闭上传连接");
    };

  } catch (e) {
    finish("M-Lab 上传连接失败", String(e));
  }
}

/**
 * 汇总测速结果。
 */
function showResults() {
  if (finished) return;

  var d = downloadResult;
  var u = uploadResult;

  if (!d || !u) {
    finish(
      "M-Lab 测速未完成",
      "下载或上传结果缺失。"
    );
    return;
  }

  var uploadSpeed = u.serverAverageMbps || 0;

  var uploadSource = u.serverSource ||
    "服务端未返回有效统计";

  var uploadPeakNote =
    "客户端发送窗口峰值（非服务端确认峰值）";

  var content =
    "测速平台：M-Lab NDT7" +
    "\n服务器位置：" + serverLocation +
    "\n当前入口节点：" + NODE_NAME +

    "\n\n【下载测速】" +
    "\n平均速度：" + formatSpeed(d.averageMbps) +
    "\n1秒窗口峰值：" + formatSpeed(d.peakMbps) +
    "\n接收数据：" + formatBytes(d.bytes) +
    "\n消息数量：" + d.messages +
    "\n测试耗时：" +
    ((d.endTime - d.startTime) / 1000).toFixed(2) +
    " 秒" +

    "\n\n【上传测速】" +
    "\n服务端统计速度：" + formatSpeed(uploadSpeed) +
    "\n客户端发送速度：" + formatSpeed(u.clientAverageMbps) +
    "\n客户端发送数据：" + formatBytes(u.bytes) +
    "\n服务端统计数据：" + formatBytes(u.serverBytes) +
    "\n服务端统计耗时：" +
    (u.serverElapsed / 1000).toFixed(3) +
    " 秒" +
    "\n上传统计来源：" + uploadSource +
    "\n1秒窗口峰值：" + formatSpeed(u.peakMbps) +
    "\n峰值口径：" + uploadPeakNote +
    "\n发送次数：" + (u.bytes / MESSAGE_SIZE).toFixed(0) +
    "\n服务端消息数量：" + u.messages +
    "\n测试耗时：" +
    ((u.endTime - u.startTime) / 1000).toFixed(2) +
    " 秒" +

    "\n\n【说明】" +
    "\n1. 上传主速度优先采用服务端 AppInfo.NumBytes。" +
    "\n2. AppInfo 不存在时，使用 TCPInfo.BytesReceived。" +
    "\n3. BytesAcked 是服务端发送方向，不用于计算上传。" +
    "\n4. 客户端发送速度仅代表 send() 提交的数据量。" +
    "\n5. TCP 层统计包含 WebSocket、TLS、TCP/IP 等开销。";

  finish(
    "M-Lab NDT7 双向测速完成",
    content
  );
}

/**
 * 全局超时保护。
 * 下载 10 秒 + 上传 10 秒，另留连接及切换时间。
 */
globalTimer = setTimeout(function () {
  log("全局超时", "35 秒保护触发");

  finish(
    "M-Lab 测速超时",
    "测试未能在规定时间内完成，请检查网络及 WebSocket 连接。"
  );
}, 35000);

log("脚本启动", {
  node: NODE_NAME,
  testDuration: TEST_DURATION,
  messageSize: MESSAGE_SIZE,
  maxBuffered: MAX_BUFFERED
});

discoverServer();
