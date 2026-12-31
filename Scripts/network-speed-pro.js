
/*
 * Loon 节点测速 Pro
 * 作者：Qutamd
 *
 * 功能：
 * 1. 固定测试时长 / 固定数据量
 * 2. 下载 / 上传 / 双向测速
 * 3. 单线程 / 2线程 / 4线程 / 8线程
 * 4. 平均速度、最高峰值、累计流量、实际耗时
 * 5. M-Lab NDT7 下载 / 上传 / 双向测速
 *
 * 注意：
 * Cloudflare 支持下载和上传。
 * LibreSpeed 选项目前只用于下载测试。
 * M-Lab NDT7 使用单条 WebSocket 连接，不支持多线程。
 * M-Lab 固定时长模式按设定时长执行。
 * M-Lab 固定数据量模式由客户端目标数据量控制停止。
 * M-Lab 服务端可能主动关闭连接，实际完成量以结果为准。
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

function clamp(value, fallback, allowed) {
  const n = Number(value);
  return allowed.includes(n) ? n : fallback;
}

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

/* =========================================================
 * M-Lab NDT7 模块
 * ========================================================= */

function runMLab() {
  const M = {
    // 固定时长模式使用此时长。
    // 固定数据量模式不使用此时间限制。
    TEST_DURATION: seconds * 1000,

    MESSAGE_SIZE: 16384,
    SUBPROTOCOL: "net.measurementlab.ndt.v7",
    MAX_BUFFERED: 256 * 1024,
    SEND_INTERVAL: 1,
    FINAL_GRACE: 400,

    downloadURL: "",
    uploadURL: "",
    serverLocation: "未知",
    serverMachine: "未知",

    downloadResult: null,
    uploadResult: null,

    currentWS: null,
    globalTimer: null,
    finished: false,
    logs: []
  };

  function log(tag, data) {
    let line = "[" +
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

    M.logs.push(line);

    if (M.logs.length > 45) {
      M.logs.shift();
    }
  }

  function mFormatBytes(bytes) {
    bytes = Number(bytes) || 0;

    if (bytes >= 1048576) {
      return (bytes / 1048576).toFixed(2) + " MB";
    }

    if (bytes >= 1024) {
      return (bytes / 1024).toFixed(2) + " KB";
    }

    return bytes.toFixed(0) + " Bytes";
  }

  function mFormatSpeed(value) {
    return (Number(value) || 0).toFixed(2) + " Mbps";
  }

  function mSpeed(bytes, milliseconds) {
    if (!milliseconds || milliseconds <= 0) return 0;
    return bytes * 8 / milliseconds / 1000;
  }

  function mCreateResult() {
    return {
      bytes: 0,
      messages: 0,
      startTime: 0,
      endTime: 0,

      appBytes: null,
      appElapsed: 0,

      tcpBytes: null,
      tcpElapsed: 0,

      peakMbps: 0,
      secondBuckets: {},
      error: ""
    };
  }

  function recordSecond(result, bytes) {
    const second = Math.floor(
      (Date.now() - result.startTime) / 1000
    );

    if (!result.secondBuckets[second]) {
      result.secondBuckets[second] = 0;
    }

    result.secondBuckets[second] += bytes;
  }

  function calculatePeak(result) {
    let peak = 0;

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

  function mFinish(title, content) {
    if (M.finished) return;

    M.finished = true;

    if (M.globalTimer) {
      clearTimeout(M.globalTimer);
      M.globalTimer = null;
    }

    safeClose(M.currentWS);

    $done({
      title: title,
      content: content +
        "\n\n========== 测速日志 ==========\n" +
        M.logs.join("\n")
    });
  }

  function parseServerMessage(data, result, label) {
    if (typeof data !== "string") return;

    try {
      const json = JSON.parse(data);

      if (json.AppInfo) {
        if (typeof json.AppInfo.NumBytes === "number") {
          result.appBytes = json.AppInfo.NumBytes;
        }

        if (typeof json.AppInfo.ElapsedTime === "number") {
          result.appElapsed = json.AppInfo.ElapsedTime / 1000;
        }
      }

      if (json.TCPInfo) {
        const tcp = json.TCPInfo;

        if (typeof tcp.BytesReceived === "number") {
          result.tcpBytes = tcp.BytesReceived;
        }

        if (typeof tcp.ElapsedTime === "number") {
          result.tcpElapsed = tcp.ElapsedTime / 1000;
        }
      }

      result.messages++;

      if (
        label === "上传" &&
        result.messages <= 3
      ) {
        log("上传服务端采样", {
          AppInfoBytes: result.appBytes,
          TCPBytesReceived: result.tcpBytes,
          TCPElapsedMs: result.tcpElapsed
        });
      }

    } catch (e) {
      log(label + " JSON 解析异常", String(e));
    }
  }

  function discoverServer() {
    if (typeof WebSocket === "undefined") {
      mFinish(
        "WebSocket 不可用",
        "当前 Loon 脚本环境没有发现 WebSocket 对象。"
      );
      return;
    }

    const request = {
      url: "https://locate.measurementlab.net/v2/nearest/ndt/ndt7",
      timeout: 15000,
      headers: {
        "Accept": "application/json"
      }
    };

    if (nodeName) {
      request.node = nodeName;
    }

    log("服务器查询开始", {
      node: nodeName || "当前策略"
    });

    $httpClient.get(request, function (error, response, data) {
      if (M.finished) return;

      if (
        error ||
        !response ||
        (response.statusCode || response.status) !== 200
      ) {
        mFinish(
          "M-Lab 服务器查询失败",
          "HTTP 状态：" +
          (response
            ? (response.statusCode || response.status)
            : "无响应") +
          "\n错误：" + String(error || "未知")
        );
        return;
      }

      try {
        const json = JSON.parse(data);
        const list = json.results || [];

        if (!list.length) {
          mFinish(
            "没有可用服务器",
            "Locate API 没有返回 NDT7 服务器。"
          );
          return;
        }

        const item = list[0];
        const urls = item.urls || {};

        Object.keys(urls).forEach(function (key) {
          if (key.indexOf("/ndt/v7/download") !== -1) {
            M.downloadURL = urls[key];
          }

          if (key.indexOf("/ndt/v7/upload") !== -1) {
            M.uploadURL = urls[key];
          }
        });

        M.serverLocation = item.location
          ? (
              (item.location.city || "未知") +
              ", " +
              (item.location.country || "未知")
            )
          : (item.machine || "未知");

        M.serverMachine = item.machine || "未知";

        log("服务器已选择", {
          location: M.serverLocation,
          machine: M.serverMachine
        });

        if (
          !M.downloadURL ||
          !M.uploadURL
        ) {
          mFinish(
            "NDT7 地址不完整",
            "服务器没有同时返回下载和上传地址。"
          );
          return;
        }

        if (direction === "download") {
          runDownload(showSingleResult);
        } else if (direction === "upload") {
          runUpload(showSingleResult);
        } else {
          runDownload(function () {
            if (!M.finished) {
              setTimeout(function () {
                runUpload(showResults);
              }, 300);
            }
          });
        }

      } catch (e) {
        mFinish(
          "服务器数据解析失败",
          String(e)
        );
      }
    });
  }

  function getTargetBytes() {
    return mb * 1024 * 1024;
  }

  function isSizeMode() {
    return mode === "size";
  }

  function runDownload(onComplete) {
    const result = mCreateResult();
    M.downloadResult = result;

    let ws;
    let completed = false;
    let durationTimer = null;

    const targetBytes = getTargetBytes();

    function completeDownload(reason) {
      if (completed || M.finished) return;

      completed = true;

      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }

      result.endTime = Date.now();
      result.error = reason || "";

      result.averageMbps = mSpeed(
        result.bytes,
        result.endTime - result.startTime
      );

      result.peakMbps = calculatePeak(result);

      log("下载完成", {
        bytes: result.bytes,
        messages: result.messages,
        reason: reason,
        targetBytes: isSizeMode() ? targetBytes : null,
        targetReached: isSizeMode()
          ? result.bytes >= targetBytes
          : null
      });

      safeClose(ws);

      setTimeout(function () {
        if (!M.finished) onComplete();
      }, 300);
    }

    try {
      ws = new WebSocket(M.downloadURL, M.SUBPROTOCOL);
      M.currentWS = ws;

      try {
        ws.binaryType = "arraybuffer";
      } catch (e) {}

      ws.onopen = function () {
        result.startTime = Date.now();

        log("下载连接成功", {
          protocol: ws.protocol || "",
          mode: mode,
          targetBytes: isSizeMode() ? targetBytes : null
        });

        // 固定时长模式才启用计时器。
        // 固定数据量模式等待接收达到目标数据量。
        if (!isSizeMode()) {
          durationTimer = setTimeout(function () {
            completeDownload("达到测试时长");
          }, M.TEST_DURATION);
        }
      };

      ws.onmessage = function (event) {
        if (completed || M.finished) return;

        const size = getByteLength(event.data);

        if (size > 0) {
          result.bytes += size;
          result.messages++;
          recordSecond(result, size);

          if (
            isSizeMode() &&
            result.bytes >= targetBytes
          ) {
            completeDownload("达到目标数据量");
          }
        } else if (typeof event.data === "string") {
          parseServerMessage(event.data, result, "下载");
        }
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
      mFinish("M-Lab 下载连接失败", String(e));
    }
  }

  function runUpload(onComplete) {
    const result = mCreateResult();
    M.uploadResult = result;

    let ws;
    let completed = false;
    let stopping = false;

    let sendTimer = null;
    let durationTimer = null;
    let statusTimer = null;
    let graceTimer = null;

    const targetBytes = getTargetBytes();
    const uploadBuffer = new Uint8Array(M.MESSAGE_SIZE);

    for (let i = 0; i < uploadBuffer.length; i++) {
      uploadBuffer[i] = Math.floor(Math.random() * 256);
    }

    let sendCalls = 0;
    let pauseCount = 0;

    function stopTimers() {
      if (sendTimer) clearTimeout(sendTimer);
      if (durationTimer) clearTimeout(durationTimer);
      if (statusTimer) clearInterval(statusTimer);

      sendTimer = null;
      durationTimer = null;
      statusTimer = null;
    }

    function finalizeUpload(reason) {
      if (completed || M.finished) return;

      completed = true;
      stopTimers();

      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }

      result.endTime = Date.now();
      result.error = reason || "";

      result.peakMbps = calculatePeak(result);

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

      result.serverAverageMbps = mSpeed(
        result.serverBytes,
        result.serverElapsed
      );

      result.clientAverageMbps = mSpeed(
        result.bytes,
        result.endTime - result.startTime
      );

      result.sendCalls = sendCalls;
      result.pauseCount = pauseCount;

      log("上传完成", {
        reason: reason,
        sendCalls: sendCalls,
        clientBytes: result.bytes,
        serverBytes: result.serverBytes,
        serverSource: result.serverSource,
        tcpBytes: result.tcpBytes,
        appBytes: result.appBytes,
        pauseCount: pauseCount,
        targetBytes: isSizeMode() ? targetBytes : null,
        targetReached: isSizeMode()
          ? result.bytes >= targetBytes
          : null
      });

      safeClose(ws);
      onComplete();
    }

    function stopSending(reason) {
      if (stopping || completed || M.finished) return;

      stopping = true;

      if (sendTimer) {
        clearTimeout(sendTimer);
        sendTimer = null;
      }

      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }

      // 停止发送后留出时间接收服务端最终统计。
      graceTimer = setTimeout(function () {
        finalizeUpload(reason);
      }, M.FINAL_GRACE);
    }

    function sendNext() {
      if (
        completed ||
        stopping ||
        M.finished
      ) return;

      if (ws.readyState !== 1) {
        stopSending("上传连接已关闭");
        return;
      }

      // 固定时长模式检查时间。
      // 固定数据量模式不受时间限制。
      if (!isSizeMode()) {
        const elapsed = Date.now() - result.startTime;

        if (elapsed >= M.TEST_DURATION) {
          stopSending("达到测试时长");
          return;
        }
      }

      if (
        isSizeMode() &&
        result.bytes >= targetBytes
      ) {
        stopSending("达到目标数据量");
        return;
      }

      let buffered = 0;

      try {
        buffered = Number(ws.bufferedAmount) || 0;
      } catch (e) {}

      if (buffered >= M.MAX_BUFFERED) {
        pauseCount++;

        sendTimer = setTimeout(
          sendNext,
          10
        );

        return;
      }

      let sendLength = uploadBuffer.byteLength;

      if (isSizeMode()) {
        sendLength = Math.min(
          sendLength,
          targetBytes - result.bytes
        );
      }

      if (sendLength <= 0) {
        stopSending("达到目标数据量");
        return;
      }

      try {
        if (sendLength === uploadBuffer.byteLength) {
          ws.send(uploadBuffer.buffer);
        } else {
          ws.send(uploadBuffer.slice(0, sendLength).buffer);
        }

        sendCalls++;
        result.bytes += sendLength;

        recordSecond(result, sendLength);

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
        stopSending("发送数据失败：" + String(e));
        return;
      }

      sendTimer = setTimeout(
        sendNext,
        M.SEND_INTERVAL
      );
    }

    try {
      ws = new WebSocket(M.uploadURL, M.SUBPROTOCOL);
      M.currentWS = ws;

      try {
        ws.binaryType = "arraybuffer";
      } catch (e) {}

      ws.onopen = function () {
        result.startTime = Date.now();

        log("上传连接成功", {
          protocol: ws.protocol || "",
          messageSize: M.MESSAGE_SIZE,
          mode: mode,
          targetBytes: isSizeMode() ? targetBytes : null
        });

        sendNext();

        // 固定时长模式才启用计时器。
        if (!isSizeMode()) {
          durationTimer = setTimeout(function () {
            stopSending("达到测试时长");
          }, M.TEST_DURATION);
        }

        statusTimer = setInterval(function () {
          if (completed || M.finished) return;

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
        if (completed || M.finished) return;

        if (typeof event.data === "string") {
          parseServerMessage(
            event.data,
            result,
            "上传"
          );
        } else {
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

        stopSending("WebSocket 上传错误");
      };

      ws.onclose = function (event) {
        log("上传连接关闭", {
          code: event ? event.code : null,
          reason: event ? event.reason : null,
          wasClean: event ? event.wasClean : null
        });

        if (stopping) {
          finalizeUpload("服务器关闭上传连接");
        } else {
          stopSending("服务器关闭上传连接");
        }
      };

    } catch (e) {
      mFinish("M-Lab 上传连接失败", String(e));
    }
  }

  function getDownloadText() {
    const d = M.downloadResult;

    if (!d) return "";

    const reached = d.bytes >= getTargetBytes();

    return (
      "【下载测速】" +
      "\n平均速度：" + mFormatSpeed(d.averageMbps) +
      "\n1秒窗口峰值：" + mFormatSpeed(d.peakMbps) +
      "\n接收数据：" + mFormatBytes(d.bytes) +
      "\n消息数量：" + d.messages +
      "\n测试耗时：" +
      ((d.endTime - d.startTime) / 1000).toFixed(2) +
      " 秒" +
      (isSizeMode()
        ? "\n目标数据量：" + mb + " MB" +
          "\n数据量状态：" + (reached ? "已达到目标" : "未达到目标")
        : "")
    );
  }

  function getUploadText() {
    const u = M.uploadResult;

    if (!u) return "";

    const reached = u.bytes >= getTargetBytes();

    return (
      "【上传测速】" +
      "\n服务端统计速度：" + mFormatSpeed(u.serverAverageMbps) +
      "\n客户端发送速度：" + mFormatSpeed(u.clientAverageMbps) +
      "\n客户端发送数据：" + mFormatBytes(u.bytes) +
      "\n服务端统计数据：" + mFormatBytes(u.serverBytes) +
      "\n服务端统计耗时：" +
      (u.serverElapsed / 1000).toFixed(3) +
      " 秒" +
      "\n上传统计来源：" + u.serverSource +
      "\n1秒窗口峰值：" + mFormatSpeed(u.peakMbps) +
      "\n峰值口径：客户端发送窗口峰值（非服务端确认峰值）" +
      "\n发送次数：" + u.sendCalls +
      "\n服务端消息数量：" + u.messages +
      "\n测试耗时：" +
      ((u.endTime - u.startTime) / 1000).toFixed(2) +
      " 秒" +
      (isSizeMode()
        ? "\n目标数据量：" + mb + " MB" +
          "\n数据量状态：" + (reached ? "已达到目标" : "未达到目标")
        : "")
    );
  }

  function getCommonText() {
    return (
      "测速平台：M-Lab NDT7" +
      "\n服务器位置：" + M.serverLocation +
      "\n服务器机器：" + M.serverMachine +
      "\n当前入口节点：" + (nodeName || "当前策略") +
      "\n测速模式：" +
      (isSizeMode() ? "固定数据量" : "固定时长") +
      (isSizeMode()
        ? "\n目标数据量：" + mb + " MB"
        : "\n目标时长：" + seconds + " 秒") +
      "\n并发线程：单 WebSocket 连接" +
      "\n------------------------------"
    );
  }

  function getStatisticsText() {
    return (
      "\n\n【统计说明】" +
      "\n1. 上传主速度优先采用服务端 AppInfo.NumBytes。" +
      "\n2. AppInfo 不存在时，使用 TCPInfo.BytesReceived。" +
      "\n3. BytesAcked 是服务端发送方向，不用于计算上传。" +
      "\n4. 客户端发送速度仅代表 send() 提交的数据量。" +
      "\n5. TCP 层统计包含 WebSocket、TLS、TCP/IP 等开销。" +
      "\n6. 固定时长模式按照设定秒数停止。" +
      "\n7. 固定数据量模式由客户端收发数据量控制停止。" +
      "\n8. 服务端可能提前关闭连接，未达到目标时会明确标记。"
    );
  }

  function showSingleResult() {
    if (M.finished) return;

    let output = getCommonText();

    if (direction === "download") {
      output += "\n" + getDownloadText();
    } else {
      output += "\n" + getUploadText();
    }

    output += getStatisticsText();

    mFinish("M-Lab NDT7 测速完成", output);
  }

  function showResults() {
    if (M.finished) return;

    let output = getCommonText();

    output += "\n" + getDownloadText();
    output += "\n\n" + getUploadText();

    output += getStatisticsText();

    mFinish("M-Lab NDT7 双向测速完成", output);
  }

  // 固定数据量模式给予较长的安全时间。
  // 固定时长模式继续使用 35 秒保护。
  const globalTimeout = isSizeMode()
    ? 30 * 60 * 1000
    : 35000;

  M.globalTimer = setTimeout(function () {
    log("全局超时", {
      timeout: globalTimeout,
      mode: mode
    });

    mFinish(
      "M-Lab 测速超时",
      "测试超过安全时间限制，未能完成目标数据量。" +
      "\n请检查网络、WebSocket 连接及服务端是否提前关闭。"
    );
  }, globalTimeout);

  log("脚本启动", {
    node: nodeName,
    direction: direction,
    mode: mode,
    testDuration: M.TEST_DURATION,
    targetMB: mb,
    messageSize: M.MESSAGE_SIZE,
    maxBuffered: M.MAX_BUFFERED,
    globalTimeout: globalTimeout
  });

  discoverServer();
}

/* =========================================================
 * 原有 HTTP 测速模块
 * ========================================================= */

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

/* =========================================================
 * 主程序
 * ========================================================= */

(async () => {
  if (
    direction !== "download" &&
    direction !== "upload" &&
    direction !== "both"
  ) {
    finish("测速失败", "不支持的测速方向。");
    return;
  }

  if (
    mode !== "time" &&
    mode !== "size"
  ) {
    finish("测速失败", "不支持的测速模式。");
    return;
  }

  // M-Lab 独立执行，不进入原 HTTP 测速逻辑。
  if (platform === "mlab") {
    runMLab();
    return;
  }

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
      "请切换到 Cloudflare 或 M-Lab NDT7 进行上传测速。"
    );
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
    `测速模式：${mode === "size" ? "固定数据量" : "固定时长"}\n` +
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
