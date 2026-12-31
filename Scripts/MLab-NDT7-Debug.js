/**
 * M-Lab NDT7 双向测速 - 上传诊断版
 *
 * 用途：
 * 1. 下载测速
 * 2. 上传诊断
 * 3. 记录服务端 WebSocket 消息
 * 4. 记录 NDT7 AppInfo 统计
 * 5. 记录连接关闭代码、原因及 bufferedAmount
 *
 * 注意：
 * 此版本用于排查上传协议问题。
 * 客户端 send() 数据量不等于服务器确认接收量。
 */

var env = typeof $environment !== "undefined"
  ? ($environment.params || {})
  : {};

var NODE_NAME = env.node || "未获取";
var TEST_DURATION = 10000;
var MESSAGE_SIZE = 16384;
var SUBPROTOCOL = "net.measurementlab.ndt.v7";

var downloadURL = "";
var uploadURL = "";
var serverLocation = "未知";

var debugLogs = [];
var MAX_LOGS = 80;

var downloadResult = null;
var uploadResult = null;

var currentWS = null;
var globalTimer = null;
var finished = false;

function log(tag, data) {
  var time = new Date().toISOString().substr(11, 12);
  var line = "[" + time + "] " + tag;

  if (data !== undefined) {
    try {
      line += " " + (
        typeof data === "string"
          ? data
          : JSON.stringify(data)
      );
    } catch (e) {
      line += " [日志序列化失败]";
    }
  }

  debugLogs.push(line);

  if (debugLogs.length > MAX_LOGS) {
    debugLogs.shift();
  }
}

function shortText(text, max) {
  text = String(text);
  return text.length > max
    ? text.substring(0, max) + "...[截断]"
    : text;
}

function formatBytes(bytes) {
  if (bytes >= 1048576) {
    return (bytes / 1048576).toFixed(2) + " MB";
  }

  if (bytes >= 1024) {
    return (bytes / 1024).toFixed(2) + " KB";
  }

  return bytes + " Bytes";
}

function speed(bytes, ms) {
  if (!ms || ms <= 0) return 0;
  return bytes * 8 / ms / 1000;
}

function formatSpeed(value) {
  return value.toFixed(2) + " Mbps";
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

  var output =
    content +
    "\n\n========== WebSocket 诊断日志 ==========\n" +
    debugLogs.join("\n");

  $done({
    title: title,
    content: output
  });
}

/**
 * 解析服务端 NDT7 文本消息
 */
function parseServerMessage(data, result, direction) {
  if (typeof data !== "string") return;

  log(direction + " 服务端文本消息", shortText(data, 1500));

  try {
    var json = JSON.parse(data);

    log(direction + " JSON 消息结构", {
      keys: Object.keys(json),
      MsgType: json.MsgType,
      Type: json.Type,
      type: json.type,
      AppInfo: json.AppInfo || null,
      ConnectionInfo: json.ConnectionInfo || null
    });

    if (json.AppInfo) {
      if (typeof json.AppInfo.NumBytes === "number") {
        result.serverBytes = json.AppInfo.NumBytes;
      }

      if (typeof json.AppInfo.ElapsedTime === "number") {
        result.serverElapsed =
          json.AppInfo.ElapsedTime / 1000;
      }
    }

  } catch (e) {
    log(direction + " JSON解析异常", String(e));
  }
}

/**
 * 查询 M-Lab NDT7 服务器
 */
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

  if (env.node) {
    request.node = env.node;
  }

  log("Locate 请求开始", {
    node: NODE_NAME,
    url: request.url
  });

  $httpClient.get(request, function (error, response, data) {
    if (finished) return;

    log("Locate API 响应", {
      status: response ? response.status : null,
      error: error ? String(error) : null,
      body: shortText(data || "", 2000)
    });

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

      log("服务器信息", {
        machine: item.machine || null,
        location: item.location || null,
        downloadURL: downloadURL,
        uploadURL: uploadURL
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
 * 下载测速
 */
function runDownload() {
  var result = createResult();
  downloadResult = result;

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

      result.endTime = Date.now();
      result.error = reason || "";

      log("下载结束", {
        reason: reason,
        bytes: result.bytes,
        messages: result.messages,
        readyState: ws.readyState
      });

      safeClose(ws);

      result.averageMbps = speed(
        result.bytes,
        result.endTime - result.startTime
      );

      result.peakMbps = calculatePeak(result);

      setTimeout(function () {
        if (!finished) runUpload();
      }, 300);
    }

    ws.onopen = function () {
      result.startTime = Date.now();

      log("下载 WebSocket OPEN", {
        readyState: ws.readyState,
        protocol: ws.protocol || "",
        extensions: ws.extensions || ""
      });

      setTimeout(function () {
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

        if (result.messages <= 3) {
          log("下载二进制消息", {
            message: result.messages,
            bytes: size,
            totalBytes: result.bytes
          });
        }
      } else {
        parseServerMessage(
          event.data,
          result,
          "下载"
        );
      }
    };

    ws.onerror = function (event) {
      log("下载 WebSocket ERROR", {
        message: event && event.message
          ? event.message
          : String(event || ""),
        readyState: ws.readyState
      });

      completeDownload("WebSocket 下载错误");
    };

    ws.onclose = function (event) {
      log("下载 WebSocket CLOSE", {
        code: event ? event.code : null,
        reason: event ? event.reason : null,
        wasClean: event ? event.wasClean : null
      });

      completeDownload("服务器关闭下载连接");
    };

  } catch (e) {
    log("下载连接创建异常", String(e));

    finish(
      "M-Lab 下载连接失败",
      String(e)
    );
  }
}

/**
 * 上传诊断
 *
 * 保留之前的客户端发送方式，
 * 但增加服务端消息和缓冲区记录。
 */
function runUpload() {
  var result = createResult();
  uploadResult = result;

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

    for (var i = 0; i < uploadBuffer.length; i++) {
      uploadBuffer[i] = Math.floor(Math.random() * 256);
    }

    var sendInterval = null;
    var statusInterval = null;

    function completeUpload(reason) {
      if (completed || finished) return;

      completed = true;

      if (sendInterval) {
        clearInterval(sendInterval);
      }

      if (statusInterval) {
        clearInterval(statusInterval);
      }

      result.endTime = Date.now();
      result.error = reason || "";

      log("上传结束", {
        reason: reason,
        clientBytes: result.bytes,
        serverBytes: result.serverBytes,
        messages: result.messages,
        readyState: ws.readyState,
        bufferedAmount: ws.bufferedAmount
      });

      safeClose(ws);

      result.clientAverageMbps = speed(
        result.bytes,
        result.endTime - result.startTime
      );

      result.serverAverageMbps =
        result.serverElapsed > 0
          ? speed(
              result.serverBytes,
              result.serverElapsed
            )
          : 0;

      result.peakMbps = calculatePeak(result);

      showResults();
    }

    ws.onopen = function () {
      result.startTime = Date.now();

      log("上传 WebSocket OPEN", {
        readyState: ws.readyState,
        protocol: ws.protocol || "",
        extensions: ws.extensions || ""
      });

      setTimeout(function () {
        completeUpload("达到测试时长");
      }, TEST_DURATION);

      /*
       * 诊断用途：
       * 暂时保留旧版发送逻辑。
       * 不将客户端发送量当作服务端确认数据量。
       */
      sendInterval = setInterval(function () {
        if (completed || finished) return;

        if (ws.readyState !== 1) {
          log("上传连接非 OPEN", {
            readyState: ws.readyState
          });

          completeUpload("上传连接已关闭");
          return;
        }

        if (Date.now() - result.startTime >= TEST_DURATION) {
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
          log("上传 send 异常", String(e));

          completeUpload(
            "发送数据失败：" + String(e)
          );
        }

      }, 1);

      statusInterval = setInterval(function () {
        if (completed || finished) return;

        log("上传发送状态", {
          clientBytes: result.bytes,
          serverBytes: result.serverBytes,
          messages: result.messages,
          bufferedAmount: ws.bufferedAmount,
          readyState: ws.readyState
        });

      }, 1000);
    };

    ws.onmessage = function (event) {
      if (completed || finished) return;

      result.messages++;

      var data = event.data;
      var size = getByteLength(data);

      if (typeof data === "string") {
        parseServerMessage(
          data,
          result,
          "上传"
        );
      } else {
        log("上传收到非文本消息", {
          dataType: typeof data,
          byteLength: size,
          constructor:
            data && data.constructor
              ? data.constructor.name
              : null
        });
      }
    };

    ws.onerror = function (event) {
      log("上传 WebSocket ERROR", {
        message: event && event.message
          ? event.message
          : String(event || ""),
        readyState: ws.readyState,
        bufferedAmount: ws.bufferedAmount
      });

      completeUpload("WebSocket 上传错误");
    };

    ws.onclose = function (event) {
      log("上传 WebSocket CLOSE", {
        code: event ? event.code : null,
        reason: event ? event.reason : null,
        wasClean: event ? event.wasClean : null
      });

      completeUpload("服务器关闭上传连接");
    };

  } catch (e) {
    log("上传连接创建异常", String(e));

    finish(
      "M-Lab 上传连接失败",
      String(e)
    );
  }
}

/**
 * 最终结果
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

  var uploadSpeed =
    u.serverAverageMbps > 0
      ? u.serverAverageMbps
      : u.clientAverageMbps;

  var uploadSource =
    u.serverAverageMbps > 0
      ? "服务器 AppInfo（服务端统计）"
      : "客户端 send() 调用量估算（非服务器确认吞吐量）";

  var content =
    "测速平台：M-Lab NDT7 上传诊断版" +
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
    "\n显示速度：" + formatSpeed(uploadSpeed) +
    "\n1秒窗口峰值估算：" + formatSpeed(u.peakMbps) +
    "\n客户端发送数据：" + formatBytes(u.bytes) +
    "\n服务器统计数据：" + formatBytes(u.serverBytes) +
    "\n服务器统计耗时：" + u.serverElapsed.toFixed(3) +
    " 秒" +
    "\n消息数量：" + u.messages +
    "\n测试耗时：" +
    ((u.endTime - u.startTime) / 1000).toFixed(2) +
    " 秒" +
    "\n上传统计依据：" + uploadSource +

    "\n\n说明：" +
    "\n本版本只增加诊断日志，没有修复上传协议。" +
    "\n客户端发送量不等于服务器确认接收量。" +
    "\n请将下面的 WebSocket 诊断日志完整发回分析。";

  finish(
    "M-Lab NDT7 双向测速诊断完成",
    content
  );
}

/**
 * 全局超时保护
 */
globalTimer = setTimeout(function () {
  log("全局超时", "35秒保护触发");

  finish(
    "M-Lab 测速超时",
    "测试未能在规定时间内完成，请检查 WebSocket 连接。"
  );

}, 35000);

log("脚本启动", {
  node: NODE_NAME,
  testDuration: TEST_DURATION,
  messageSize: MESSAGE_SIZE
});

discoverServer();
