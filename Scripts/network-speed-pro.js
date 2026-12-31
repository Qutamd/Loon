
/*
 * Loon 节点测速 Pro
 * 作者：Qutamd
 *
 * 功能：
 * 1. 固定测试时长 / 固定数据量
 * 2. 下载 / 上传 / 双向测速
 * 3. 单线程 / 2线程 / 4线程 / 8线程
 * 4. 平均速度、1秒窗口峰值、累计流量、实际耗时
 * 5. M-Lab NDT7 下载 / 上传 / 双向测速
 * 6. Cloudflare / LibreSpeed / M-Lab 服务器位置及机器标识
 *
 * 速度单位：MB/s 在前，Mbps 在后。
 * 换算采用十进制：1 MB/s = 8 Mbps。
 */

const CONFIG = {
  cloudflare: {
    name: "Cloudflare（全球）",
    download: true,
    upload: true,
    country: "",
    downloadUrl: bytes =>
      `https://speed.cloudflare.com/__down?bytes=${bytes}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.cloudflare.com/__down?bytes=1&rand=${Date.now()}_${Math.random()}`,
    uploadUrl: "https://speed.cloudflare.com/__up",
    host: "speed.cloudflare.com"
  },

  "librespeed-sg": {
    name: "LibreSpeed（新加坡服务器）",
    download: true,
    upload: false,
    country: "SG",
    downloadUrl: bytes =>
      `https://speedtest.dsgroupmedia.com/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speedtest.dsgroupmedia.com/backend/empty.php?rand=${Date.now()}_${Math.random()}`,
    host: "speedtest.dsgroupmedia.com"
  },

  "librespeed-jp": {
    name: "LibreSpeed（日本服务器）",
    download: true,
    upload: false,
    country: "JP",
    downloadUrl: bytes =>
      `https://librespeed.a573.net/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://librespeed.a573.net/backend/empty.php?rand=${Date.now()}_${Math.random()}`,
    host: "librespeed.a573.net"
  },

  "librespeed-eu": {
    name: "LibreSpeed（欧洲服务器）",
    download: true,
    upload: false,
    country: "DE",
    downloadUrl: bytes =>
      `https://de4.backend.librespeed.org/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://de4.backend.librespeed.org/empty.php?rand=${Date.now()}_${Math.random()}`,
    host: "de4.backend.librespeed.org"
  },

  "librespeed-us": {
    name: "LibreSpeed（美国服务器）",
    download: true,
    upload: false,
    country: "US",
    downloadUrl: bytes =>
      `https://speed.riverside.rocks/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.riverside.rocks/backend/empty.php?rand=${Date.now()}_${Math.random()}`,
    host: "speed.riverside.rocks"
  }
};

const args = typeof $argument === "object" && $argument
  ? $argument
  : {};

const platformAliases = {
  "Cloudflare（全球）": "cloudflare",
  "M-Lab NDT7": "mlab",
  "M-Lab NDT7（Google 测速技术）": "mlab",
  "LibreSpeed（新加坡服务器）": "librespeed-sg",
  "LibreSpeed（日本服务器）": "librespeed-jp",
  "LibreSpeed（欧洲服务器）": "librespeed-eu",
  "LibreSpeed（美国服务器）": "librespeed-us"
};

const rawPlatform = String(args.platform || "cloudflare");
const platform = platformAliases[rawPlatform] || rawPlatform;

const mode = String(args.mode || "time");
const direction = String(args.direction || "download");

function clamp(value, fallback, allowed) {
  const n = typeof value === "number"
    ? value
    : parseFloat(String(value == null ? "" : value).trim());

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
  bytes = Number(bytes) || 0;

  if (bytes >= 1024 * 1024) {
    return (bytes / 1024 / 1024).toFixed(2) + " MB";
  }

  if (bytes >= 1024) {
    return (bytes / 1024).toFixed(1) + " KB";
  }

  return bytes.toFixed(0) + " Bytes";
}

function formatSpeedPair(bytesPerSecond) {
  const value = Number(bytesPerSecond) || 0;

  return (
    (value / 1000000).toFixed(2) +
    " MB/s（" +
    (value * 8 / 1000000).toFixed(2) +
    " Mbps）"
  );
}

function finish(title, message) {
  $done({
    title: title,
    message: message,
    content: message
  });
}

/* =========================================================
 * 服务器位置识别
 * ========================================================= */

const COUNTRY_NAMES = {
  JP: { en: "Japan", zh: "日本" },
  SG: { en: "Singapore", zh: "新加坡" },
  HK: { en: "Hong Kong", zh: "中国香港" },
  TW: { en: "Taiwan", zh: "中国台湾" },
  KR: { en: "South Korea", zh: "韩国" },
  US: { en: "United States", zh: "美国" },
  DE: { en: "Germany", zh: "德国" },
  GB: { en: "United Kingdom", zh: "英国" },
  FR: { en: "France", zh: "法国" },
  NL: { en: "Netherlands", zh: "荷兰" },
  AU: { en: "Australia", zh: "澳大利亚" },
  CA: { en: "Canada", zh: "加拿大" },
  IN: { en: "India", zh: "印度" },
  TH: { en: "Thailand", zh: "泰国" },
  MY: { en: "Malaysia", zh: "马来西亚" },
  ID: { en: "Indonesia", zh: "印度尼西亚" },
  PH: { en: "Philippines", zh: "菲律宾" },
  VN: { en: "Vietnam", zh: "越南" },
  BR: { en: "Brazil", zh: "巴西" },
  IT: { en: "Italy", zh: "意大利" },
  ES: { en: "Spain", zh: "西班牙" },
  CH: { en: "Switzerland", zh: "瑞士" },
  SE: { en: "Sweden", zh: "瑞典" },
  FI: { en: "Finland", zh: "芬兰" },
  NO: { en: "Norway", zh: "挪威" },
  AE: { en: "United Arab Emirates", zh: "阿联酋" },
  RU: { en: "Russia", zh: "俄罗斯" }
};

const CITY_NAMES = {
  Tokyo: "东京",
  Osaka: "大阪",
  Kyoto: "京都",
  Yokohama: "横滨",
  Nagoya: "名古屋",
  Singapore: "新加坡",
  "Hong Kong": "香港",
  Taipei: "台北",
  Seoul: "首尔",
  "Los Angeles": "洛杉矶",
  "San Jose": "圣何塞",
  "San Francisco": "旧金山",
  Seattle: "西雅图",
  Chicago: "芝加哥",
  Dallas: "达拉斯",
  Miami: "迈阿密",
  "New York": "纽约",
  Ashburn: "阿什本",
  Frankfurt: "法兰克福",
  Berlin: "柏林",
  London: "伦敦",
  Paris: "巴黎",
  Amsterdam: "阿姆斯特丹",
  Sydney: "悉尼",
  Melbourne: "墨尔本",
  Bangkok: "曼谷",
  "Kuala Lumpur": "吉隆坡",
  Manila: "马尼拉",
  Jakarta: "雅加达",
  Mumbai: "孟买",
  Delhi: "新德里",
  Dubai: "迪拜",
  Toronto: "多伦多",
  Vancouver: "温哥华",
  Sao Paulo: "圣保罗",
  Milan: "米兰",
  Madrid: "马德里",
  Zurich: "苏黎世",
  Stockholm: "斯德哥尔摩",
  Helsinki: "赫尔辛基",
  Oslo: "奥斯陆"
};

/*
 * Cloudflare CF-Ray 机房代码。
 * 只有明确映射的代码才用于城市显示。
 */
const CF_COLOS = {
  NRT: ["Tokyo", "JP"],
  HND: ["Tokyo", "JP"],
  KIX: ["Osaka", "JP"],
  NGO: ["Nagoya", "JP"],
  HKG: ["Hong Kong", "HK"],
  SIN: ["Singapore", "SG"],
  TPE: ["Taipei", "TW"],
  ICN: ["Seoul", "KR"],
  LAX: ["Los Angeles", "US"],
  SJC: ["San Jose", "US"],
  SFO: ["San Francisco", "US"],
  SEA: ["Seattle", "US"],
  ORD: ["Chicago", "US"],
  DFW: ["Dallas", "US"],
  MIA: ["Miami", "US"],
  IAD: ["Ashburn", "US"],
  JFK: ["New York", "US"],
  FRA: ["Frankfurt", "DE"],
  BER: ["Berlin", "DE"],
  LHR: ["London", "GB"],
  CDG: ["Paris", "FR"],
  AMS: ["Amsterdam", "NL"],
  SYD: ["Sydney", "AU"],
  MEL: ["Melbourne", "AU"],
  BKK: ["Bangkok", "TH"],
  KUL: ["Kuala Lumpur", "MY"],
  MNL: ["Manila", "PH"],
  CGK: ["Jakarta", "ID"],
  BOM: ["Mumbai", "IN"],
  DEL: ["Delhi", "IN"],
  DXB: ["Dubai", "AE"],
  YYZ: ["Toronto", "CA"],
  YVR: ["Vancouver", "CA"],
  GRU: ["Sao Paulo", "BR"],
  MXP: ["Milan", "IT"],
  MAD: ["Madrid", "ES"],
  ZRH: ["Zurich", "CH"],
  ARN: ["Stockholm", "SE"],
  HEL: ["Helsinki", "FI"],
  OSL: ["Oslo", "NO"]
};

function normalizeCountry(value) {
  if (!value) return "";

  const raw = String(value).trim();
  const upper = raw.toUpperCase();

  if (COUNTRY_NAMES[upper]) return upper;

  const aliases = {
    JAPAN: "JP",
    SINGAPORE: "SG",
    "HONG KONG": "HK",
    TAIWAN: "TW",
    "SOUTH KOREA": "KR",
    KOREA: "KR",
    "UNITED STATES": "US",
    USA: "US",
    "UNITED STATES OF AMERICA": "US",
    GERMANY: "DE",
    "UNITED KINGDOM": "GB",
    UK: "GB",
    FRANCE: "FR",
    NETHERLANDS: "NL",
    AUSTRALIA: "AU",
    CANADA: "CA",
    INDIA: "IN",
    THAILAND: "TH",
    MALAYSIA: "MY",
    INDONESIA: "ID",
    PHILIPPINES: "PH",
    VIETNAM: "VN",
    BRAZIL: "BR",
    ITALY: "IT",
    SPAIN: "ES",
    SWITZERLAND: "CH",
    SWEDEN: "SE",
    FINLAND: "FI",
    NORWAY: "NO",
    "UNITED ARAB EMIRATES": "AE",
    RUSSIA: "RU"
  };

  return aliases[upper] || "";
}

function formatLocation(city, country) {
  const code = normalizeCountry(country);

  if (!code) return "位置未知";

  const countryInfo = COUNTRY_NAMES[code];

  if (!countryInfo) return "位置未知";

  const cityText = String(city || "").trim();

  if (cityText) {
    const cityCN = CITY_NAMES[cityText];

    if (cityCN) {
      return (
        cityText + ", " + code +
        "「" + countryInfo.zh + cityCN + "」"
      );
    }

    /*
     * 未知城市名称不擅自翻译或猜测。
     * 仍可显示服务端明确返回的英文城市名。
     */
    return (
      cityText + ", " + code +
      "「" + countryInfo.zh + "（" + cityText + "）」"
    );
  }

  return countryInfo.en + "「" + countryInfo.zh + "」";
}

function getHeader(headers, name) {
  if (!headers) return "";

  const key = Object.keys(headers).find(
    item => item.toLowerCase() === name.toLowerCase()
  );

  return key ? String(headers[key] || "") : "";
}

function getCloudflareLocation(headers) {
  const ray = getHeader(headers, "cf-ray");
  const match = ray.match(/-([A-Z]{3})$/i);

  if (!match) {
    return {
      location: "位置未知",
      colo: "",
      ray: ray
    };
  }

  const colo = match[1].toUpperCase();
  const city = CF_COLOS[colo];

  if (!city) {
    return {
      location: "位置未知",
      colo: colo,
      ray: ray
    };
  }

  return {
    location: formatLocation(city[0], city[1]),
    colo: colo,
    ray: ray
  };
}

function getHttpServerInfo(headers) {
  if (platform === "cloudflare") {
    const cf = getCloudflareLocation(headers);

    return {
      location: cf.location,
      machine: selected.host,
      identifier: cf.colo
        ? "Cloudflare 边缘机房：" + cf.colo
        : (cf.ray ? "CF-Ray：" + cf.ray : "未提供")
    };
  }

  const country = selected.country || "";
  const countryInfo = COUNTRY_NAMES[country];

  return {
    location: countryInfo
      ? formatLocation("", country)
      : "位置未知",
    machine: selected.host || "未知",
    identifier: getHeader(headers, "server") || "未提供"
  };
}

/* =========================================================
 * M-Lab NDT7 模块
 * ========================================================= */

function runMLab() {
  const M = {
    TEST_DURATION: seconds * 1000,
    MESSAGE_SIZE: 16384,
    SUBPROTOCOL: "net.measurementlab.ndt.v7",
    MAX_BUFFERED: 512 * 1024,
    SEND_INTERVAL: 1,
    FINAL_GRACE: 400,

    downloadURL: "",
    uploadURL: "",

    serverLocation: "位置未知",
    serverMachine: "未知",

    downloadResult: null,
    uploadResult: null,

    currentWS: null,
    globalTimer: null,
    finished: false
  };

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

  function mFormatSpeed(mbps) {
    const value = Number(mbps) || 0;

    return (
      (value / 8).toFixed(2) +
      " MB/s（" +
      value.toFixed(2) +
      " Mbps）"
    );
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
      measureEndTime: 0,

      appBytes: null,
      appElapsed: 0,
      tcpBytes: null,
      tcpElapsed: 0,

      peakMbps: 0,
      secondBuckets: {},

      error: "",
      status: ""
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

    const endTime = result.measureEndTime ||
      result.endTime ||
      Date.now();

    Object.keys(result.secondBuckets).forEach(function (key) {
      const second = Number(key);
      const bucketStart = result.startTime + second * 1000;
      const bucketEnd = bucketStart + 1000;

      const actualDuration = Math.max(
        0,
        Math.min(endTime, bucketEnd) -
        Math.max(result.startTime, bucketStart)
      );

      if (actualDuration <= 0) return;

      const bytes = result.secondBuckets[key];

      const speed = bytes /
        (actualDuration / 1000) *
        8 / 1000000;

      peak = Math.max(peak, speed);
    });

    return peak;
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
      if (ws && ws.readyState < 2) ws.close();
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
      content: content
    });
  }

  function parseServerMessage(data, result) {
    if (typeof data !== "string") return;

    try {
      const json = JSON.parse(data);

      if (json.AppInfo) {
        if (typeof json.AppInfo.NumBytes === "number") {
          result.appBytes = json.AppInfo.NumBytes;
        }

        if (typeof json.AppInfo.ElapsedTime === "number") {
          result.appElapsed =
            json.AppInfo.ElapsedTime / 1000000;
        }
      }

      if (json.TCPInfo) {
        const tcp = json.TCPInfo;

        if (typeof tcp.BytesReceived === "number") {
          result.tcpBytes = tcp.BytesReceived;
        }

        if (typeof tcp.ElapsedTime === "number") {
          result.tcpElapsed =
            tcp.ElapsedTime / 1000000;
        }
      }

      result.messages++;
    } catch (e) {}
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

    if (nodeName) request.node = nodeName;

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
          (
            response
              ? (response.statusCode || response.status)
              : "无响应"
          ) +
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

        const location = item.location || {};

        M.serverLocation = formatLocation(
          location.city || "",
          location.country || ""
        );

        M.serverMachine = item.machine || "未提供";

        if (!M.downloadURL || !M.uploadURL) {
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
        mFinish("服务器数据解析失败", String(e));
      }
    });
  }

  function getTargetBytes() {
    return mb * 1024 * 1024;
  }

  function isSizeMode() {
    return mode === "size";
  }

  function getTargetStatus(bytes, failed) {
    if (!isSizeMode()) {
      return failed ? "测试失败" : "测试完成";
    }

    if (bytes >= getTargetBytes()) return "已达到目标";
    if (failed) return "测试失败";

    return "服务器提前结束（未达到目标）";
  }

  /* -------------------- 下载测速 -------------------- */

  function runDownload(onComplete) {
    const result = mCreateResult();
    M.downloadResult = result;

    let ws;
    let completed = false;
    let durationTimer = null;

    const targetBytes = getTargetBytes();

    function completeDownload(reason, failed) {
      if (completed || M.finished) return;

      completed = true;

      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }

      result.endTime = Date.now();
      result.measureEndTime = result.endTime;
      result.error = reason || "";

      const duration = Math.max(
        1,
        result.endTime - result.startTime
      );

      result.averageMbps = mSpeed(
        result.bytes,
        duration
      );

      result.peakMbps = Math.max(
        calculatePeak(result),
        result.averageMbps
      );

      result.status = getTargetStatus(
        result.bytes,
        !!failed
      );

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

        if (!isSizeMode()) {
          durationTimer = setTimeout(function () {
            completeDownload("达到测试时长", false);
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
            completeDownload("达到目标数据量", false);
          }
        } else if (typeof event.data === "string") {
          parseServerMessage(event.data, result);
        }
      };

      ws.onerror = function () {
        completeDownload("WebSocket 下载错误", true);
      };

      ws.onclose = function () {
        completeDownload("服务器关闭下载连接", false);
      };

    } catch (e) {
      mFinish("M-Lab 下载连接失败", String(e));
    }
  }

  /* -------------------- 上传测速 -------------------- */

  function runUpload(onComplete) {
    const result = mCreateResult();
    M.uploadResult = result;

    let ws;
    let completed = false;
    let stopping = false;

    let sendTimer = null;
    let durationTimer = null;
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

      sendTimer = null;
      durationTimer = null;
    }

    function finalizeUpload(reason, failed) {
      if (completed || M.finished) return;

      completed = true;
      stopTimers();

      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }

      result.endTime = Date.now();
      result.measureEndTime =
        result.measureEndTime || result.endTime;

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
        result.serverElapsed * 1000
      );

      const actualDuration = Math.max(
        1,
        result.measureEndTime - result.startTime
      );

      result.clientAverageMbps = mSpeed(
        result.bytes,
        actualDuration
      );

      result.peakMbps = Math.max(
        result.peakMbps,
        result.clientAverageMbps
      );

      result.sendCalls = sendCalls;
      result.pauseCount = pauseCount;

      result.status = getTargetStatus(
        result.bytes,
        !!failed
      );

      safeClose(ws);
      onComplete();
    }

    function stopSending(reason, failed) {
      if (stopping || completed || M.finished) return;

      stopping = true;
      result.measureEndTime = Date.now();

      if (sendTimer) {
        clearTimeout(sendTimer);
        sendTimer = null;
      }

      if (durationTimer) {
        clearTimeout(durationTimer);
        durationTimer = null;
      }

      graceTimer = setTimeout(function () {
        finalizeUpload(reason, !!failed);
      }, M.FINAL_GRACE);
    }

    function sendNext() {
      if (completed || stopping || M.finished) return;

      if (ws.readyState !== 1) {
        stopSending("上传连接已关闭", false);
        return;
      }

      if (
        !isSizeMode() &&
        Date.now() - result.startTime >= M.TEST_DURATION
      ) {
        stopSending("达到测试时长", false);
        return;
      }

      if (isSizeMode() && result.bytes >= targetBytes) {
        stopSending("达到目标数据量", false);
        return;
      }

      let buffered = 0;

      try {
        buffered = Number(ws.bufferedAmount) || 0;
      } catch (e) {}

      if (buffered >= M.MAX_BUFFERED) {
        pauseCount++;
        sendTimer = setTimeout(sendNext, 10);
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
        stopSending("达到目标数据量", false);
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

      } catch (e) {
        stopSending("发送数据失败：" + String(e), true);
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

        sendNext();

        if (!isSizeMode()) {
          durationTimer = setTimeout(function () {
            stopSending("达到测试时长", false);
          }, M.TEST_DURATION);
        }
      };

      ws.onmessage = function (event) {
        if (completed || M.finished) return;

        if (typeof event.data === "string") {
          parseServerMessage(event.data, result);
        }
      };

      ws.onerror = function () {
        stopSending("WebSocket 上传错误", true);
      };

      ws.onclose = function () {
        if (stopping) {
          finalizeUpload("服务器关闭上传连接", false);
        } else {
          stopSending("服务器关闭上传连接", false);
        }
      };

    } catch (e) {
      mFinish("M-Lab 上传连接失败", String(e));
    }
  }

  /* -------------------- M-Lab 结果 -------------------- */

  function getDownloadText() {
    const d = M.downloadResult;

    if (!d) return "";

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
          "\n数据量状态：" + d.status
        : "")
    );
  }

  function getUploadText() {
    const u = M.uploadResult;

    if (!u) return "";

    return (
      "【上传测速】" +
      "\n上传平均速度：" + mFormatSpeed(u.clientAverageMbps) +
      "\n上传最高峰值：" + mFormatSpeed(u.peakMbps) +
      "\n服务端平均速度（参考）：" + mFormatSpeed(u.serverAverageMbps) +
      "\n客户端发送数据：" + mFormatBytes(u.bytes) +
      "\n服务端统计数据：" + mFormatBytes(u.serverBytes) +
      "\n服务端统计耗时：" +
      u.serverElapsed.toFixed(3) +
      " 秒" +
      "\n上传统计来源：" + u.serverSource +
      "\n峰值口径：客户端提交数据的1秒窗口峰值" +
      "\n发送次数：" + u.sendCalls +
      "\n服务端消息数量：" + u.messages +
      "\n测试耗时：" +
      ((u.measureEndTime - u.startTime) / 1000).toFixed(2) +
      " 秒" +
      (isSizeMode()
        ? "\n目标数据量：" + mb + " MB" +
          "\n数据量状态：" + u.status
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
      "\n1. 上传主平均速度和峰值均采用客户端提交数据统计。" +
      "\n2. 服务端 AppInfo.NumBytes 优先用于服务端参考速度。" +
      "\n3. AppInfo 不存在时，使用 TCPInfo.BytesReceived。" +
      "\n4. BytesAcked 不用于计算上传速度。" +
      "\n5. 客户端 send() 提交量不等同于服务端确认接收量。" +
      "\n6. 固定时长模式按照设定秒数停止。" +
      "\n7. 固定数据量模式由客户端传输量控制停止。" +
      "\n8. 服务端提前关闭且未达到目标时，会明确标记。" +
      "\n9. 速度单位采用十进制：1 MB/s = 8 Mbps。"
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

  const globalTimeout = isSizeMode()
    ? 30 * 60 * 1000
    : Math.max(
        35000,
        seconds * (direction === "both" ? 2 : 1) * 1000 + 15000
      );

  M.globalTimer = setTimeout(function () {
    mFinish(
      "M-Lab 测速超时",
      "测试超过安全时间限制，未能完成目标数据量。" +
      "\n请检查网络、WebSocket 连接及服务端状态。"
    );
  }, globalTimeout);

  discoverServer();
}

/* =========================================================
 * HTTP 测速模块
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
      const end = Date.now();
      const elapsed = Math.max(end - start, 1);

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
        received: received,
        startTime: start,
        endTime: end,
        headers: headers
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
  return await httpRequest(
    selected.pingUrl(),
    "GET"
  );
}

function createPayload(bytes) {
  return "A".repeat(bytes);
}

/*
 * 将每个并发请求的数据量按请求持续时间分配到秒窗口。
 * 同一窗口内的并发请求会合并统计。
 */
function updateResult(result, bytes, elapsed, response) {
  if (bytes <= 0 || elapsed <= 0 || !response) return;

  result.totalBytes += bytes;
  result.completed++;

  const testStart = result.startTime;

  const requestStart = Math.max(
    response.startTime,
    testStart
  );

  const requestEnd = response.endTime;
  const duration = requestEnd - requestStart;

  if (duration <= 0) return;

  const first = Math.max(
    0,
    Math.floor((requestStart - testStart) / 1000)
  );

  const last = Math.max(
    first,
    Math.floor((requestEnd - testStart) / 1000)
  );

  for (let i = first; i <= last; i++) {
    const bucketStart = testStart + i * 1000;
    const bucketEnd = bucketStart + 1000;

    const overlap = Math.max(
      0,
      Math.min(requestEnd, bucketEnd) -
      Math.max(requestStart, bucketStart)
    );

    if (overlap <= 0) continue;

    if (!result.windowBuckets[i]) {
      result.windowBuckets[i] = 0;
    }

    result.windowBuckets[i] +=
      bytes * overlap / duration;
  }
}

function calculateHttpPeak(result) {
  let peak = 0;

  const start = result.startTime;
  const end = result.endTime;

  Object.keys(result.windowBuckets || {}).forEach(key => {
    const index = Number(key);
    const bucketStart = start + index * 1000;
    const bucketEnd = bucketStart + 1000;

    const actualDuration = Math.max(
      0,
      Math.min(end, bucketEnd) -
      Math.max(start, bucketStart)
    );

    if (actualDuration <= 0) return;

    const bytes = result.windowBuckets[key];
    const speed = bytes / (actualDuration / 1000);

    peak = Math.max(peak, speed);
  });

  const average = result.totalBytes /
    Math.max((end - start) / 1000, 0.001);

  /*
   * 避免并发请求间隔或首尾窗口造成峰值低于平均值。
   * 当估算窗口值低于整体平均值时，以平均值作为保守下限。
   */
  return Math.max(peak, average);
}

function createHttpResult() {
  return {
    totalBytes: 0,
    peak: 0,
    completed: 0,
    failed: 0,
    elapsed: 0,
    startTime: 0,
    endTime: 0,
    windowBuckets: {}
  };
}

/* -------------------- 固定时长测试 -------------------- */

async function runTimedTest(type) {
  const result = createHttpResult();

  const start = Date.now();
  result.startTime = start;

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
            response.elapsed,
            response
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
            response.elapsed,
            response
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

  result.endTime = Date.now();

  result.elapsed = Math.max(
    (result.endTime - start) / 1000,
    0.001
  );

  result.peak = calculateHttpPeak(result);

  return result;
}

/* -------------------- 固定数据量测试 -------------------- */

async function runFixedTest(type) {
  const result = createHttpResult();

  const targetBytes = mb * 1024 * 1024;
  let remaining = targetBytes;

  const start = Date.now();
  result.startTime = start;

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
            response.elapsed,
            response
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
            response.elapsed,
            response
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

  result.endTime = Date.now();

  result.elapsed = Math.max(
    (result.endTime - start) / 1000,
    0.001
  );

  result.peak = calculateHttpPeak(result);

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
    `${label}平均速度：${formatSpeedPair(average)}\n` +
    `${label}最高峰值：${formatSpeedPair(result.peak)}\n` +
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

  if (mode !== "time" && mode !== "size") {
    finish("测速失败", "不支持的测速模式。");
    return;
  }

  if (platform === "mlab") {
    runMLab();
    return;
  }

  if (!selected) {
    finish(
      "测速失败",
      "不支持的测速平台：" + rawPlatform
    );
    return;
  }

  if (
    (direction === "upload" || direction === "both") &&
    !selected.upload
  ) {
    finish(
      "暂不支持上传",
      selected.name +
      " 当前只配置了下载接口。\n" +
      "请切换到 Cloudflare 或 M-Lab NDT7 进行上传测速。"
    );
    return;
  }

  let pingResult = null;

  try {
    pingResult = await measurePing();
  } catch (e) {}

  let downloadResult = null;
  let uploadResult = null;

  if (
    direction === "download" ||
    direction === "both"
  ) {
    downloadResult = await runDirection("download");
  }

  if (
    direction === "upload" ||
    direction === "both"
  ) {
    uploadResult = await runDirection("upload");
  }

  const serverInfo = getHttpServerInfo(
    pingResult ? pingResult.headers : null
  );

  const pingText = pingResult
    ? pingResult.elapsed + " ms"
    : "失败";

  let output =
    `测速平台：${selected.name}\n` +
    `服务器位置：${serverInfo.location}\n` +
    `服务器机器：${serverInfo.machine}\n` +
    `服务器标识：${serverInfo.identifier}\n` +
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
    `当前入口节点：${nodeName || "当前策略"}\n` +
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

  output +=
    "统计说明：平均速度按总传输量和实际耗时计算；" +
    "峰值按并发请求合并后的1秒窗口估算。" +
    "\n服务器位置以测速接口实际返回的信息为准；" +
    "无法确认城市时仅显示国家或地区。" +
    "\n测试时间：" + new Date().toLocaleString();

  finish("节点测速 Pro", output);

})().catch(error => {
  finish(
    "节点测速失败",
    String(error && error.message ? error.message : error)
  );
});
