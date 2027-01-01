/*
 * 节点测速
 * 作者：
 *
 * 功能：
 * 1. 固定测试时长 / 固定数据量
 * 2. 下载 / 上传 / 双向测速
 * 3. 1 / 2 / 4 / 8 / 16 / 32 线程
 * 4. 平均速度、最高峰值、累计流量、实际耗时
 * 5. M-Lab NDT7 下载 / 上传 / 双向测速
 * 6. Cloudflare 接入机房识别
 * 7. LibreSpeed 服务器区域及主机名显示
 * 8. M-Lab 国家及城市中文显示
 *
 * 速度单位：MB/s 在前，Mbps 在后。
 * 换算采用十进制：1 MB/s = 8 Mbps。
 *
 * 双向测速：下载完成后再进行上传。
 */

const CONFIG = {
  cloudflare: {
    name: "Cloudflare（全球）",
    download: true,
    upload: true,
    location: "Cloudflare 全球边缘网络",
    machine: "Cloudflare Edge（边缘网络）",
    downloadUrl: bytes =>
      `https://speed.cloudflare.com/__down?bytes=${bytes}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.cloudflare.com/__down?bytes=1&rand=${Date.now()}_${Math.random()}`,
    uploadUrl: "https://speed.cloudflare.com/__up"
  },

  "librespeed-sg": {
    name: "LibreSpeed（新加坡服务器）",
    download: true,
    upload: false,
    location: "Singapore「新加坡」",
    machine: "speedtest.dsgroupmedia.com",
    downloadUrl: bytes =>
      `https://speedtest.dsgroupmedia.com/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speedtest.dsgroupmedia.com/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-jp": {
    name: "LibreSpeed（日本服务器）",
    download: true,
    upload: false,
    location: "Japan「日本」",
    machine: "librespeed.a573.net",
    downloadUrl: bytes =>
      `https://librespeed.a573.net/backend/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://librespeed.a573.net/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-eu": {
    name: "LibreSpeed（欧洲服务器）",
    download: true,
    upload: false,
    location: "Europe「欧洲，具体国家未确认」",
    machine: "de4.backend.librespeed.org",
    downloadUrl: bytes =>
      `https://de4.backend.librespeed.org/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://de4.backend.librespeed.org/empty.php?rand=${Date.now()}_${Math.random()}`
  },

  "librespeed-us": {
    name: "LibreSpeed（美国服务器）",
    download: true,
    upload: false,
    location: "United States「美国，配置区域」",
    machine: "speed.riverside.rocks",
    downloadUrl: bytes =>
      `https://speed.riverside.rocks/garbage.php?ckSize=${Math.max(1, Math.ceil(bytes / 1048576))}&rand=${Date.now()}_${Math.random()}`,
    pingUrl: () =>
      `https://speed.riverside.rocks/backend/empty.php?rand=${Date.now()}_${Math.random()}`
  }
};

const args = typeof $argument === "object" && $argument
  ? $argument
  : {};

const platformAliases = {
  "Cloudflare（全球）": "cloudflare",
  "M-Lab NDT7（Google 测速技术）": "mlab",
  "LibreSpeed（新加坡服务器）": "librespeed-sg",
  "LibreSpeed（日本服务器）": "librespeed-jp",
  "LibreSpeed（欧洲服务器）": "librespeed-eu",
  "LibreSpeed（美国服务器）": "librespeed-us"
};

const rawPlatform = String(args.platform || "cloudflare");
const platform = platformAliases[rawPlatform] || rawPlatform;

const mode = String(args.mode || "time");
const direction = String(args.direction || "both");

function clamp(value, fallback, allowed) {
  const n = typeof value === "number"
    ? value
    : parseFloat(String(value == null ? "" : value).trim());

  return allowed.includes(n) ? n : fallback;
}

// 默认测试时长：10 秒
const seconds = clamp(args.seconds, 10, [5, 10, 15, 20, 30]);

// 默认下载量：20 MB
const mb = clamp(args.mb, 20, [4, 10, 20, 50, 100]);

// 默认线程数：8，最高支持32线程。
// 插件选项使用中文标签；parseFloat 可解析“2线程”“8线程”，
// “单线程”则单独映射为 1。
const rawThreads = String(args.threads == null ? "8线程" : args.threads).trim();
const threadValue = rawThreads === "单线程" ? 1 : rawThreads;
const threads = clamp(threadValue, 8, [1, 2, 4, 8, 16, 32]);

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

  if (bytes >= 1000000) {
    return (bytes / 1000000).toFixed(2) + " MB";
  }

  if (bytes >= 1000) {
    return (bytes / 1000).toFixed(1) + " KB";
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
 * 地理位置映射
 * ========================================================= */

const COUNTRY_ZH = {
  US: "美国", USA: "美国",
  JP: "日本", JPN: "日本",
  SG: "新加坡", SGP: "新加坡",
  DE: "德国", DEU: "德国",
  NL: "荷兰", NLD: "荷兰",
  GB: "英国", GBR: "英国", UK: "英国",
  FR: "法国", FRA: "法国",
  CA: "加拿大", CAN: "加拿大",
  AU: "澳大利亚", AUS: "澳大利亚",
  HK: "中国香港", TW: "中国台湾",
  KR: "韩国", KOR: "韩国",
  IN: "印度", IND: "印度",
  BR: "巴西", BRA: "巴西",
  ES: "西班牙", ESP: "西班牙",
  IT: "意大利", ITA: "意大利",
  CH: "瑞士", CHE: "瑞士",
  SE: "瑞典", SWE: "瑞典",
  FI: "芬兰", FIN: "芬兰",
  NO: "挪威", NOR: "挪威",
  PL: "波兰", POL: "波兰",
  IE: "爱尔兰", IRL: "爱尔兰",
  BE: "比利时", BEL: "比利时",
  AT: "奥地利", AUT: "奥地利",
  CZ: "捷克", CZE: "捷克",
  RU: "俄罗斯", RUS: "俄罗斯",
  TH: "泰国", THA: "泰国",
  ID: "印度尼西亚", IDN: "印度尼西亚",
  MY: "马来西亚", MYS: "马来西亚",
  PH: "菲律宾", PHL: "菲律宾",
  VN: "越南", VNM: "越南",
  CN: "中国", CHN: "中国",
  NZ: "新西兰", NZL: "新西兰",
  MX: "墨西哥", MEX: "墨西哥",
  AR: "阿根廷", ARG: "阿根廷",
  ZA: "南非", ZAF: "南非",
  TR: "土耳其", TUR: "土耳其",
  AE: "阿联酋", ARE: "阿联酋",
  IL: "以色列", ISR: "以色列",
  PT: "葡萄牙", PRT: "葡萄牙",
  GR: "希腊", GRC: "希腊",
  RO: "罗马尼亚", ROU: "罗马尼亚",
  HU: "匈牙利", HUN: "匈牙利",
  DK: "丹麦", DNK: "丹麦"
};

const COUNTRY_NAME_ZH = {
  "United States": "美国",
  "United States of America": "美国",
  Japan: "日本",
  Singapore: "新加坡",
  Germany: "德国",
  Netherlands: "荷兰",
  "United Kingdom": "英国",
  France: "法国",
  Canada: "加拿大",
  Australia: "澳大利亚",
  "Hong Kong": "中国香港",
  Taiwan: "中国台湾",
  "South Korea": "韩国",
  Korea: "韩国",
  India: "印度",
  Brazil: "巴西",
  Spain: "西班牙",
  Italy: "意大利",
  Switzerland: "瑞士",
  Sweden: "瑞典",
  Finland: "芬兰",
  Norway: "挪威",
  Poland: "波兰",
  Ireland: "爱尔兰",
  Belgium: "比利时",
  Austria: "奥地利",
  "Czech Republic": "捷克",
  Czechia: "捷克",
  Russia: "俄罗斯",
  Thailand: "泰国",
  Indonesia: "印度尼西亚",
  Malaysia: "马来西亚",
  Philippines: "菲律宾",
  Vietnam: "越南",
  China: "中国",
  "New Zealand": "新西兰",
  Mexico: "墨西哥",
  Argentina: "阿根廷",
  "South Africa": "南非",
  Turkey: "土耳其",
  Türkiye: "土耳其",
  "United Arab Emirates": "阿联酋",
  Israel: "以色列",
  Portugal: "葡萄牙",
  Greece: "希腊",
  Romania: "罗马尼亚",
  Hungary: "匈牙利",
  Denmark: "丹麦"
};

const CITY_ZH = {
  Tokyo: "东京",
  Osaka: "大阪",
  Nagoya: "名古屋",
  Fukuoka: "福冈",
  Sapporo: "札幌",
  Singapore: "新加坡",
  "Hong Kong": "香港",
  Taipei: "台北",
  Seoul: "首尔",
  Busan: "釜山",
  Frankfurt: "法兰克福",
  Berlin: "柏林",
  Munich: "慕尼黑",
  London: "伦敦",
  Manchester: "曼彻斯特",
  Paris: "巴黎",
  Amsterdam: "阿姆斯特丹",
  "New York": "纽约",
  "Los Angeles": "洛杉矶",
  "San Francisco": "旧金山",
  Seattle: "西雅图",
  Chicago: "芝加哥",
  Dallas: "达拉斯",
  Miami: "迈阿密",
  Washington: "华盛顿",
  Sydney: "悉尼",
  Melbourne: "墨尔本",
  Toronto: "多伦多",
  Vancouver: "温哥华",
  "Sao Paulo": "圣保罗",
  Zurich: "苏黎世",
  Stockholm: "斯德哥尔摩",
  Helsinki: "赫尔辛基",
  Oslo: "奥斯陆",
  Warsaw: "华沙",
  Dublin: "都柏林",
  Brussels: "布鲁塞尔",
  Vienna: "维也纳",
  Prague: "布拉格",
  Moscow: "莫斯科",
  Bangkok: "曼谷",
  Jakarta: "雅加达",
  "Kuala Lumpur": "吉隆坡",
  Manila: "马尼拉",
  "Ho Chi Minh City": "胡志明市",
  Hanoi: "河内",
  Dubai: "迪拜",
  "Tel Aviv": "特拉维夫",
  Lisbon: "里斯本",
  Athens: "雅典",
  Bucharest: "布加勒斯特",
  Budapest: "布达佩斯",
  Copenhagen: "哥本哈根"
};

function getCountryChinese(country) {
  if (!country) return "";

  const value = String(country).trim();

  if (COUNTRY_ZH[value]) {
    return COUNTRY_ZH[value];
  }

  const upper = value.toUpperCase();

  if (COUNTRY_ZH[upper]) {
    return COUNTRY_ZH[upper];
  }

  return COUNTRY_NAME_ZH[value] || "";
}

function formatServerLocation(city, country) {
  const countryText = String(country || "").trim();
  const cityText = String(city || "").trim();

  if (!countryText) return "位置未知";

  const countryZh = getCountryChinese(countryText);

  if (!countryZh) {
    return countryText + "「国家中文名称未映射」";
  }

  if (cityText) {
    const cityZh = CITY_ZH[cityText];

    if (cityZh) {
      return cityText + ", " +
        countryText +
        "「" + countryZh + cityZh + "」";
    }
  }

  return countryText + "「" + countryZh + "」";
}

/* =========================================================
 * Cloudflare 接入机房识别
 * ========================================================= */

const CF_COLO = {
  NRT: ["Tokyo", "JP", "日本东京"],
  KIX: ["Osaka", "JP", "日本大阪"],
  SIN: ["Singapore", "SG", "新加坡"],
  HKG: ["Hong Kong", "HK", "中国香港"],
  ICN: ["Seoul", "KR", "韩国首尔"],
  GMP: ["Seoul", "KR", "韩国首尔"],
  TPE: ["Taipei", "TW", "中国台湾台北"],
  LHR: ["London", "GB", "英国伦敦"],
  LGW: ["London", "GB", "英国伦敦"],
  FRA: ["Frankfurt", "DE", "德国法兰克福"],
  AMS: ["Amsterdam", "NL", "荷兰阿姆斯特丹"],
  CDG: ["Paris", "FR", "法国巴黎"],
  JFK: ["New York", "US", "美国纽约"],
  EWR: ["New York", "US", "美国纽约"],
  LAX: ["Los Angeles", "US", "美国洛杉矶"],
  SJC: ["San Francisco", "US", "美国旧金山"],
  SFO: ["San Francisco", "US", "美国旧金山"],
  SEA: ["Seattle", "US", "美国西雅图"],
  ORD: ["Chicago", "US", "美国芝加哥"],
  DFW: ["Dallas", "US", "美国达拉斯"],
  MIA: ["Miami", "US", "美国迈阿密"],
  IAD: ["Washington", "US", "美国华盛顿"],
  SYD: ["Sydney", "AU", "澳大利亚悉尼"],
  MEL: ["Melbourne", "AU", "澳大利亚墨尔本"],
  YYZ: ["Toronto", "CA", "加拿大多伦多"],
  YVR: ["Vancouver", "CA", "加拿大温哥华"],
  GRU: ["Sao Paulo", "BR", "巴西圣保罗"],
  ZRH: ["Zurich", "CH", "瑞士苏黎世"],
  ARN: ["Stockholm", "SE", "瑞典斯德哥尔摩"],
  HEL: ["Helsinki", "FI", "芬兰赫尔辛基"],
  OSL: ["Oslo", "NO", "挪威奥斯陆"],
  WAW: ["Warsaw", "PL", "波兰华沙"],
  DUB: ["Dublin", "IE", "爱尔兰都柏林"],
  BRU: ["Brussels", "BE", "比利时布鲁塞尔"],
  VIE: ["Vienna", "AT", "奥地利维也纳"],
  PRG: ["Prague", "CZ", "捷克布拉格"],
  MOW: ["Moscow", "RU", "俄罗斯莫斯科"],
  BKK: ["Bangkok", "TH", "泰国曼谷"],
  KUL: ["Kuala Lumpur", "MY", "马来西亚吉隆坡"],
  MNL: ["Manila", "PH", "菲律宾马尼拉"],
  DXB: ["Dubai", "AE", "阿联酋迪拜"]
};

function parseCloudflareRay(headers) {
  if (!headers) return null;

  const key = Object.keys(headers).find(
    name => name.toLowerCase() === "cf-ray"
  );

  if (!key) return null;

  const ray = String(headers[key] || "");
  const match = ray.match(/-([A-Z]{3})$/i);

  if (!match) return null;

  const colo = match[1].toUpperCase();
  const info = CF_COLO[colo];

  if (!info) {
    return {
      colo: colo,
      location: "Cloudflare 接入机房代码：" + colo
    };
  }

  return {
    colo: colo,
    location: info[0] + ", " + info[1] + "「" + info[2] + "」"
  };
}

/* =========================================================
 * M-Lab NDT7
 * ========================================================= */

function runMLab() {
  const M = {
    TEST_DURATION: seconds * 1000,
    MESSAGE_SIZE: 16384,
    SUBPROTOCOL: "net.measurementlab.ndt.v7",
    MAX_BUFFERED: 512 * 1024,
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

    if (nodeName) {
      request.node = nodeName;
    }

    $httpClient.get(request, function (error, response, data) {
      if (M.finished) return;

      const status = response
        ? (response.statusCode || response.status)
        : 0;

      if (error || !response || status !== 200) {
        mFinish(
          "M-Lab 服务器查询失败",
          "HTTP 状态：" + (status || "无响应") +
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

        M.serverLocation = formatServerLocation(
          location.city,
          location.country
        );

        M.serverMachine = item.machine || "未提供机器名称";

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

    if (bytes >= getTargetBytes()) {
      return "已达到目标";
    }

    if (failed) {
      return "测试失败";
    }

    return "服务器提前结束（未达到目标）";
  }

  /* 下载 */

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

      result.averageMbps = mSpeed(
        result.bytes,
        result.endTime - result.startTime
      );

      result.peakMbps = calculatePeak(result);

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

  /* 上传 */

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
      result.error = reason || "";

      result.measureEndTime =
        result.measureEndTime || result.endTime;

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

      const actualUploadDuration = Math.max(
        1,
        result.measureEndTime - result.startTime
      );

      result.clientAverageMbps = mSpeed(
        result.bytes,
        actualUploadDuration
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

      if (!isSizeMode()) {
        if (Date.now() - result.startTime >= M.TEST_DURATION) {
          stopSending("达到测试时长", false);
          return;
        }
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

      sendTimer = setTimeout(sendNext, 1);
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

  /* M-Lab 结果 */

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
      "\n测试时间：" + new Date().toLocaleString() +
      "\n测速服务器位置：" + M.serverLocation +
      "\n测速服务器机器：" + M.serverMachine +
      "\n当前入口节点：" + (nodeName || "当前策略") +
      "\n测速模式：" +
      (isSizeMode() ? "固定数据量" : "固定时长") +
      (isSizeMode()
        ? "\n目标数据量：" + mb + " MB"
        : "\n目标时长：" + seconds + " 秒") +
      "\n并发线程：单 WebSocket 连接" +
      "\n上传缓冲区上限：" + (M.MAX_BUFFERED / 1024) + " KB" +
      "\n------------------------------"
    );
  }

  function getStatisticsText() {
    return (
      "\n\n【统计说明】" +
      "\n1. 上传主平均速度和峰值均采用客户端提交数据统计。" +
      "\n2. 服务端 AppInfo.NumBytes 优先用于服务端参考速度。" +
      "\n3. AppInfo 不存在时，使用 TCPInfo.BytesReceived。" +
      "\n4. BytesAcked 是服务端发送方向，不用于计算上传。" +
      "\n5. 客户端 send() 提交量不等同于服务端确认接收量。" +
      "\n6. TCP 层统计包含 WebSocket、TLS、TCP/IP 等开销。" +
      "\n7. 固定时长模式按照设定秒数停止提交数据。" +
      "\n8. 固定数据量模式由客户端发送量控制停止。" +
      "\n9. 服务端提前关闭且未达到目标时，会明确标记。" +
      "\n10. 速度单位采用十进制：1 MB/s = 8 Mbps。"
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
      "\n请检查网络、WebSocket 连接及服务端是否提前关闭。"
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

  if (nodeName) {
    request.node = nodeName;
  }

  if (method === "POST") {
    request.headers = {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-cache"
    };

    request.body = body;
  }

  return request;
}

let detectedServerLocation = "";
let detectedServerMachine = "";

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

      if (platform === "cloudflare") {
        const cf = parseCloudflareRay(headers);

        if (cf) {
          detectedServerLocation = cf.location;
          detectedServerMachine =
            "Cloudflare Edge（边缘接入节点，机房代码 " +
            cf.colo + "）";
        }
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
  const start = Date.now();

  await httpRequest(
    selected.pingUrl(),
    "GET"
  );

  return Date.now() - start;
}

function createPayload(bytes) {
  return "A".repeat(bytes);
}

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

    result.windowBuckets[i] += bytes * overlap / duration;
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

  return peak;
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
    windowBuckets: {},
    status: ""
  };
}

/* 固定时长 */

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
  result.status = "测试完成";

  return result;
}

/* =========================================================
 * 固定数据量：任务额度预留与回收
 *
 * 每个 Worker 在发起请求前同步预留额度。
 * JavaScript 同一事件循环内，预留操作不会被其他
 * Worker 插入执行，因此不会重复领取同一份额度。
 *
 * 请求失败：归还本次预留额度。
 * 下载不足：只统计实际收到的额度，并归还差额。
 * 下载超出：统计时最多计入本次预留额度。
 * ========================================================= */

async function runFixedTest(type) {
  const result = createHttpResult();

  const targetBytes = mb * 1024 * 1024;

  // 尚未分配给 Worker 的额度
  let remaining = targetBytes;

  // 全局失败次数
  let totalFailures = 0;

  const MAX_FAILURES = 20;

  const start = Date.now();
  result.startTime = start;

  // 归还任务额度
  function releaseReservation(bytes) {
    if (bytes <= 0) return;

    remaining = Math.min(
      targetBytes,
      remaining + bytes
    );
  }

  // 领取任务额度
  // 该函数内部没有 await，额度预留是同步完成的
  function reserveTask() {
    if (remaining <= 0) return 0;

    const chunkSize = type === "download"
      ? CHUNK
      : UPLOAD_CHUNK;

    const amount = Math.min(
      chunkSize,
      remaining
    );

    remaining -= amount;

    return amount;
  }

  async function worker() {
    while (true) {
      if (totalFailures >= MAX_FAILURES) {
        return;
      }

      // 先预留额度，再发请求
      const amount = reserveTask();

      if (amount <= 0) {
        return;
      }

      try {
        let response;

        if (type === "download") {
          response = await httpRequest(
            selected.downloadUrl(amount),
            "GET"
          );

          // 优先使用响应实际字节数
          const actualReceived = response.received > 0
            ? response.received
            : amount;

          // 本次任务最多只计入预留额度
          const creditedBytes = Math.min(
            actualReceived,
            amount
          );

          updateResult(
            result,
            creditedBytes,
            response.elapsed,
            response
          );

          // 下载不足：归还未完成部分，供其他 Worker 领取
          if (creditedBytes < amount) {
            releaseReservation(amount - creditedBytes);
          }

        } else {
          const payload = createPayload(amount);

          response = await httpRequest(
            selected.uploadUrl,
            "POST",
            payload
          );

          // 上传成功后才计入完成数据量
          updateResult(
            result,
            amount,
            response.elapsed,
            response
          );
        }

      } catch (e) {
        result.failed++;
        totalFailures++;

        // 请求失败，归还本次预留额度
        releaseReservation(amount);

        if (totalFailures < MAX_FAILURES) {
          await sleep(300);
        }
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

  result.status = result.totalBytes >= targetBytes
    ? "已达到目标"
    : "未达到目标（失败重试次数已达上限或请求未完成）";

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
    `${label}失败请求：${result.failed}\n` +
    (mode === "size"
      ? `${label}数据量状态：${result.status}\n`
      : "")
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

  let pingText = "失败";

  try {
    pingText = (await measurePing()) + " ms";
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

  let serverLocation = selected.location || "位置未知";
  let serverMachine = selected.machine || "未知";

  if (platform === "cloudflare") {
    if (detectedServerLocation) {
      serverLocation = detectedServerLocation;
    } else {
      serverLocation = "未能从 CF-Ray 确认接入机房";
    }

    serverMachine = detectedServerMachine ||
      "Cloudflare 全球边缘网络（具体机房未知）";
  }

  let output =
    `测速平台：${selected.name}\n` +
    `测速服务器位置：${serverLocation}\n` +
    `测速服务器机器：${serverMachine}\n` +
    `测速模式：${mode === "size" ? "固定数据量" : "固定时长"}\n` +
    `测速方向：${
      direction === "both"
        ? "双向（先下载后上传）"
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

  if (platform === "cloudflare") {
    output +=
      "位置说明：Cloudflare 接入边缘机房，不代表源站物理位置。\n";
  } else {
    output +=
      "位置说明：显示的是配置服务器区域，未必代表实时物理机房。\n";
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

  finish("节点测速", output);

})().catch(error => {
  finish(
    "节点测速失败",
    String(error && error.message ? error.message : error)
  );
});
