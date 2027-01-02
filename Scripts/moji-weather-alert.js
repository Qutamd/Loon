// 墨迹天气异常天气提醒
// 1) http-request: 从系统天气请求抓定位（同彩云插件）
// 2) http-response: 解析墨迹 App weather.api.moji.com 返回中的预警字段
// 3) cron/generic: 用定位查未来12小时预报，异常天气时通知
const KEY_LOC = "moji_alert_location";
const KEY_LAST = "moji_alert_last";

function notify(title, sub, body) {
  if (typeof $notification !== "undefined") $notification.post(title, sub || "", body || "");
}

function saveLoc(lat, lon) {
  const had = $persistentStore.read(KEY_LOC);
  $persistentStore.write(JSON.stringify({ latitude: lat, longitude: lon, ts: Date.now() }), KEY_LOC);
  if (!had) notify("墨迹天气提醒", "", "获取定位成功");
}

function extractAlerts(obj, out, depth) {
  if (!obj || depth > 6) return;
  if (Array.isArray(obj)) { obj.forEach(v => extractAlerts(v, out, depth + 1)); return; }
  if (typeof obj === "object") {
    const keys = Object.keys(obj);
    const hit = keys.some(k => /alert|warning|warn|alarm|yujing/i.test(k));
    if (hit) {
      const text = keys.filter(k => /title|name|type|level|content|desc|text/i.test(k))
        .map(k => obj[k]).filter(v => typeof v === "string" && v.length > 1).join(" ");
      if (text) out.push(text);
    }
    keys.forEach(k => extractAlerts(obj[k], out, depth + 1));
  }
}

if (typeof $request !== "undefined" && typeof $response === "undefined") {
  const url = $request.url || "";
  const m = url.match(/\/weather\/[^/]+\/(-?[0-9.]+)\/(-?[0-9.]+)/) ||
            url.match(/\/availability\/(-?[0-9.]+)\/(-?[0-9.]+)/) ||
            url.match(/weather\/.*?\/(-?[0-9.]+)\/(-?[0-9.]+)\?/) ||
            url.match(/geocode\/(-?[0-9.]+)\/(-?[0-9.]+)\//) ||
            url.match(/geocode=(-?[0-9.]+),(-?[0-9.]+)/) ||
            url.match(/v2\/availability\/(-?[0-9.]+)\/(-?[0-9.]+)\//);
  if (m) saveLoc(m[1], m[2]);
  $done({});
} else if (typeof $response !== "undefined") {
  try {
    const data = JSON.parse($response.body || "{}");
    const alerts = [];
    extractAlerts(data, alerts, 0);
    const uniq = [...new Set(alerts)].filter(t => /预警|暴雨|大风|雷电|高温|低温|寒潮|台风|雾|霾|冰雹|暴雪|干旱|霜冻/.test(t));
    if (uniq.length) {
      const msg = uniq.slice(0, 3).join("\n");
      if ($persistentStore.read(KEY_LAST) !== msg) {
        $persistentStore.write(msg, KEY_LAST);
        notify("墨迹天气预警", "", msg);
      }
    }
  } catch (e) {}
  $done({});
} else {
  const locRaw = $persistentStore.read(KEY_LOC);
  if (!locRaw) {
    notify("墨迹天气提醒", "未找到定位", "请先打开一次系统天气 App 获取定位");
    $done({ title: "墨迹天气提醒", content: "未找到定位，请先打开一次系统天气 App" });
  } else {
    const loc = JSON.parse(locRaw);
    const url = "https://api.open-meteo.com/v1/forecast?latitude=" + loc.latitude +
      "&longitude=" + loc.longitude +
      "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,wind_gusts_10m,visibility" +
      "&forecast_hours=12&timezone=Asia%2FShanghai";
    $httpClient.get({ url: url, timeout: 15000 }, (err, resp, data) => {
      if (err) { $done({ title: "墨迹天气提醒", content: "查询失败：" + err }); return; }
      try {
        const h = JSON.parse(data).hourly;
        const issues = [];
        const codes = { 95: "雷暴", 96: "雷暴伴冰雹", 99: "强雷暴伴冰雹", 65: "大雨", 82: "暴雨", 75: "大雪", 86: "大雪", 45: "雾", 48: "雾凇" };
        for (let i = 0; i < h.time.length; i++) {
          const t = h.time[i].slice(11, 16);
          if (codes[h.weather_code[i]]) issues.push(t + " " + codes[h.weather_code[i]]);
          if (h.precipitation[i] >= 10) issues.push(t + " 强降水 " + h.precipitation[i] + "mm");
          if (h.wind_gusts_10m[i] >= 62) issues.push(t + " 大风阵风 " + Math.round(h.wind_gusts_10m[i]) + "km/h");
          if (h.temperature_2m[i] >= 35) issues.push(t + " 高温 " + h.temperature_2m[i] + "°C");
          if (h.temperature_2m[i] <= 0) issues.push(t + " 低温 " + h.temperature_2m[i] + "°C");
          if (h.visibility && h.visibility[i] < 1000) issues.push(t + " 能见度低 " + h.visibility[i] + "m");
        }
        const uniq = [...new Set(issues)];
        if (uniq.length) {
          const msg = uniq.slice(0, 6).join("\n");
          notify("异常天气提醒", "未来12小时", msg);
          $done({ title: "异常天气提醒", content: msg });
        } else {
          $done({ title: "墨迹天气提醒", content: "未来12小时无异常天气" });
        }
      } catch (e) {
        $done({ title: "墨迹天气提醒", content: "解析失败" });
      }
    });
  }
}
