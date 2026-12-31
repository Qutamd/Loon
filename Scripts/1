
/**
 * M-Lab NDT7 WebSocket 兼容性探测
 * 用途：测试 Loon JS 是否能建立 M-Lab WebSocket 连接
 * 注意：本脚本是能力探测，不是正式测速。
 */

var finished = false;
var ws = null;
var receivedBytes = 0;
var receivedMessages = 0;
var startedAt = 0;

var env = typeof $environment !== "undefined"
  ? ($environment.params || {})
  : {};

var nodeName = env.node || "";

function finish(title, message) {
  if (finished) return;
  finished = true;

  try {
    if (ws) ws.close();
  } catch (e) {}

  $done({
    title: title,
    content: message
  });
}

function getByteLength(data) {
  if (data instanceof ArrayBuffer) {
    return data.byteLength;
  }

  if (typeof ArrayBuffer !== "undefined" &&
      ArrayBuffer.isView &&
      ArrayBuffer.isView(data)) {
    return data.byteLength;
  }

  if (typeof data === "string") {
    return data.length;
  }

  return 0;
}

function connectNDT7(url, location) {
  try {
    ws = new WebSocket(
      url,
      "net.measurementlab.ndt.v7"
    );

    try {
      ws.binaryType = "arraybuffer";
    } catch (e) {}

    ws.onopen = function () {
      startedAt = Date.now();

      console.log("WebSocket 握手成功");
      console.log("服务器位置：" + location);
      console.log("当前入口节点：" + (nodeName || "未获取"));

      // 仅进行短时间数据接收探测
      setTimeout(function () {
        var elapsed = (Date.now() - startedAt) / 1000;
        var speed = elapsed > 0
          ? receivedBytes * 8 / elapsed / 1000000
          : 0;

        finish(
          "M-Lab WebSocket 连接成功",
          "服务器：" + location +
          "\n入口节点：" + (nodeName || "未获取") +
          "\n连接状态：握手成功" +
          "\n接收消息：" + receivedMessages +
          "\n接收数据：" + receivedBytes + " Bytes" +
          "\n接收速率：" + speed.toFixed(2) + " Mbps" +
          "\n结论：当前运行环境可以建立 NDT7 WebSocket 连接。"
        );
      }, 3000);
    };

    ws.onmessage = function (event) {
      receivedMessages++;

      try {
        receivedBytes += getByteLength(event.data);
      } catch (e) {}

    };

    ws.onerror = function (event) {
      finish(
        "WebSocket 连接失败",
        "服务器：" + location +
        "\n错误事件：" + String(event) +
        "\n当前节点：" + (nodeName || "未获取")
      );
    };

    ws.onclose = function (event) {
      if (!finished) {
        finish(
          "WebSocket 连接关闭",
          "关闭代码：" + (event.code || "未知") +
          "\n关闭原因：" + (event.reason || "无") +
          "\n已接收数据：" + receivedBytes + " Bytes"
        );
      }
    };

  } catch (e) {
    finish(
      "WebSocket 创建失败",
      "错误：" + String(e) +
      "\n当前运行环境可能不支持 WebSocket 构造器。"
    );
  }
}

// 1. 检查 WebSocket 对象
if (typeof WebSocket === "undefined") {
  finish(
    "未发现 WebSocket API",
    "当前 Loon JavaScript 环境中 WebSocket 未定义。" +
    "\n暂时无法直接运行 M-Lab NDT7。"
  );
} else {
  console.log("WebSocket 类型：" + typeof WebSocket);

  // 2. 请求 M-Lab Locate API
  var request = {
    url: "https://locate.measurementlab.net/v2/nearest/ndt/ndt7",
    timeout: 10000,
    headers: {
      "Accept": "application/json"
    }
  };

  if (nodeName) {
    request.node = nodeName;
  }

  $httpClient.get(request, function (error, response, data) {
    if (finished) return;

    if (error || !response || response.status !== 200) {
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
      var results = json.results || [];

      if (!results.length) {
        finish(
          "没有可用的 M-Lab 服务器",
          "Locate API 没有返回 NDT7 测速节点。"
        );
        return;
      }

      var item = results[0];
      var urls = item.urls || {};
      var downloadURL = "";

      Object.keys(urls).forEach(function (key) {
        if (key.indexOf("/ndt/v7/download") !== -1) {
          downloadURL = urls[key];
        }
      });

      if (!downloadURL) {
        finish(
          "未取得 NDT7 地址",
          "M-Lab 返回结果中没有下载 WebSocket 地址。"
        );
        return;
      }

      var location = item.location
        ? (item.location.city || "") + ", " +
          (item.location.country || "")
        : item.machine || "未知";

      console.log("M-Lab 地址：" + downloadURL);

      // 3. 尝试建立 WebSocket
      connectNDT7(downloadURL, location);

    } catch (e) {
      finish(
        "M-Lab 数据解析失败",
        String(e)
      );
    }
  });
}

// 4. 总超时保护
setTimeout(function () {
  finish(
    "连接超时",
    "在规定时间内没有完成 WebSocket 握手。" +
    "\n可能是运行环境、代理路由或服务器连接问题。"
  );
}, 15000);
