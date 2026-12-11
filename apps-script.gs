/**
 * 乖乖吃飯｜附近店家中繼站（Google Apps Script）
 *
 * 作用：網頁把「品項 + 位置 + 半徑」傳過來，這支 Script 拿你的金鑰去問
 *       Google Places API (New)，再把整理好的店家清單回傳給網頁。
 *       金鑰只存在這裡，不會出現在網頁原始碼或 GitHub 上。
 *
 * 設定方式：
 *   1. 專案設定（齒輪）→ 指令碼屬性 → 新增屬性
 *        屬性：PLACES_API_KEY   值：你的 API 金鑰
 *   2. 部署 → 新增部署作業 → 類型選「網頁應用程式」
 *        執行身分：我    誰可以存取：所有人
 *   3. 複製「網頁應用程式網址」，貼到 index.html 的 CONFIG.PLACES_API_URL
 *
 * 之後如果改了這支 Script，要「部署 → 管理部署作業 → 編輯 → 版本選『新版本』」
 * 網址才會套用新程式。
 */

const CACHE_MINUTES = 10;   // 同一地點、同一品項 10 分鐘內不重複問 Google，省額度

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.action === "geocode") return json(geocode(p.q));
    return json(searchShops(p));
  } catch (err) {
    return json({ error: String(err && err.message || err) });
  }
}

/* ===== 找店：Text Search (New) ===== */
function searchShops(p) {
  const q = (p.q || "").trim();
  const lat = Number(p.lat), lng = Number(p.lng);
  const radius = Math.min(Math.max(Number(p.radius) || 800, 100), 5000);
  if (!q) throw new Error("缺少品項");
  if (!isFinite(lat) || !isFinite(lng)) throw new Error("缺少位置");

  // 位置取到小數點後 3 位（約 100 公尺）當快取鍵，附近的人可以共用結果
  const cacheKey = ["s", q, lat.toFixed(3), lng.toFixed(3), radius].join("|");
  const cache = CacheService.getScriptCache();
  const hit = cache.get(cacheKey);
  if (hit) return JSON.parse(hit);

  // 用包住圓形的矩形限制範圍，網頁端再用實際距離過濾一次
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.cos(lat * Math.PI / 180));
  const body = {
    textQuery: q,
    languageCode: "zh-TW",
    regionCode: "TW",
    openNow: true,
    pageSize: 20,
    locationRestriction: {
      rectangle: {
        low:  { latitude: lat - dLat, longitude: lng - dLng },
        high: { latitude: lat + dLat, longitude: lng + dLng }
      }
    }
  };
  const fields = [
    "places.id", "places.displayName", "places.location",
    "places.rating", "places.userRatingCount", "places.priceLevel",
    "places.shortFormattedAddress", "places.googleMapsUri",
    "places.currentOpeningHours.openNow", "places.businessStatus"
  ].join(",");

  const data = callPlaces("places:searchText", body, fields);
  const shops = (data.places || [])
    .filter(x => !x.businessStatus || x.businessStatus === "OPERATIONAL")
    .map(x => ({
      id: x.id,
      name: x.displayName ? x.displayName.text : "",
      lat: x.location && x.location.latitude,
      lng: x.location && x.location.longitude,
      rating: x.rating || null,
      ratingCount: x.userRatingCount || 0,
      price: x.priceLevel || "",
      address: x.shortFormattedAddress || "",
      mapsUri: x.googleMapsUri || ""
    }));

  const result = { shops };
  cache.put(cacheKey, JSON.stringify(result), CACHE_MINUTES * 60);
  return result;
}

/* ===== 手動輸入地點 → 座標（定位失敗時的備案） ===== */
function geocode(q) {
  q = (q || "").trim();
  if (!q) throw new Error("缺少地點");
  const cacheKey = "g|" + q;
  const cache = CacheService.getScriptCache();
  const hit = cache.get(cacheKey);
  if (hit) return JSON.parse(hit);

  const data = callPlaces("places:searchText",
    { textQuery: q, languageCode: "zh-TW", regionCode: "TW", pageSize: 1 },
    "places.displayName,places.location");
  const x = (data.places || [])[0];
  if (!x) throw new Error("找不到這個地點");
  const result = { name: x.displayName.text, lat: x.location.latitude, lng: x.location.longitude };
  cache.put(cacheKey, JSON.stringify(result), 6 * 60 * 60);
  return result;
}

/* ===== 共用 ===== */
function callPlaces(method, body, fields) {
  const key = PropertiesService.getScriptProperties().getProperty("PLACES_API_KEY");
  if (!key) throw new Error("尚未設定 PLACES_API_KEY");
  const res = UrlFetchApp.fetch("https://places.googleapis.com/v1/" + method, {
    method: "post",
    contentType: "application/json",
    headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": fields },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const data = JSON.parse(res.getContentText() || "{}");
  if (code !== 200) {
    const msg = data.error && data.error.message || ("HTTP " + code);
    if (code === 429) throw new Error("今天的查詢次數用完了，明天再試");
    throw new Error(msg);
  }
  return data;
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
