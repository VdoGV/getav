// @name GetAV 媒体库
// @version 1.0.3
// @author Zaka
// @description DreamBy 自定义媒体库 · GetAV（getav.co / getav.net）· 深度精简版
//
// 用法：DreamBy → 自定义媒体库 → 导入本 js。站点不用填。
// 可填参数：
//   API 域名：留空默认 https://getav.co（getav.net 同样可用，可互换）
//   中转地址：站点有 Cloudflare 校验；直连拿不到数据时自动走内置公共中转。
//             想更稳可填自己的 Cloudflare Worker / 反代地址：
//             支持 {url} 占位（会做 urlencode），或自动追加 ?url=<encodeURIComponent(url)>。
//
// 站点接口（公开 JSON）：
//   GET /api/movies?page=&limit=&category=&sortBy=&genre=&star=   列表
//   GET /api/search?q=&locale=zh&page=                             搜索
//   GET /api/movies/{番号}                                         详情 + videoSources
//   GET /api/genres?limit=&sort=popular&locale=zh                  题材
//   GET /api/stars?page=&limit=&sort=popular                       演员
//
// 播放说明：
//   videoSources[].url 是 HLS（index.txt），正文其实是标准 m3u8；分片伪装成
//   .woff2、密钥伪装成 .woff。本版本抓取索引并把分片/密钥改写为 .ts，通过
//   playlistText 内联交给播放器（见 resolvePlayback / gaPlaybackWithInline）。
//   片源 type 形如 raw_1080p / uc-u_1080p / uc-ltx_1080p / raw_4k / cn_720p（_partN 为分段）。

// ==================== 常量 ====================

var GETAV_ID = 'getav-library';
var GETAV_TITLE = 'GetAV';
var GETAV_VERSION = '1.0.3';
var GETAV_HOST_DEFAULT = 'https://getav.co';
var GETAV_STATIC = 'https://static.worldstatic.com';
var GETAV_LOCALE = 'zh';
var GETAV_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var GETAV_PAGE_SIZE = 24;
var GETAV_TIMEOUT = 12;
var GETAV_TIMEOUT_RELAY = 15;
var GETAV_LIST_TTL = 60 * 1000;
var GETAV_DETAIL_TTL = 10 * 60 * 1000;
var GETAV_META_TTL = 30 * 60 * 1000;

var GETAV_CAT_TITLES = {
  'hot': '热门视频',
  'hot-weekly': '本周热门',
  'hot-monthly': '本月热门',
  'latest': '最新更新',
  'new': '新片上市',
  'censored': '有码',
  'uncensored': '无码',
  'subtitle': '中文字幕',
  '4k': '4K'
};

var GETAV_CHANNELS = [
  { id: 'getav:hot', title: '热门视频', subtitle: '按日热度排行' },
  { id: 'getav:latest', title: '最新更新', subtitle: '按更新时间倒序' },
  { id: 'getav:new', title: '新片上市', subtitle: '按发行日期' },
  { id: 'getav:censored', title: '有码', subtitle: '有码影片' },
  { id: 'getav:uncensored', title: '无码', subtitle: '无码影片' },
  { id: 'getav:subtitle', title: '中文字幕', subtitle: '带中文字幕' },
  { id: 'getav:4k', title: '4K', subtitle: '4K 高清' }
];

// ==================== 状态 ====================

var GETAV_STATE = {
  host: '',
  relay: '',
  mode: '',
  inited: false,
  cache: {},
  details: {},
  detailOrder: [],
  lastError: ''
};

var GetAVMetadata = {
  id: GETAV_ID,
  name: GETAV_TITLE,
  title: GETAV_TITLE,
  version: GETAV_VERSION,
  author: 'Zaka',
  logo: '',
  icon: '',
  site: GETAV_HOST_DEFAULT,
  description: 'GetAV 自定义媒体库：热门/最新/新片/有码/无码/字幕/4K 分区，题材与演员筛选，搜索、详情、多线路（原版/无码/中文字幕/4K）HLS 播放。'
};

// ==================== 基础工具 ====================

function gaStr(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function gaInt(value, fallback) {
  var num = parseInt(value, 10);
  if (!isFinite(num)) return fallback === undefined ? 0 : fallback;
  return num;
}

function gaArgs(ctx) {
  if (!ctx) return {};
  if (typeof ctx === 'object') return ctx;
  if (typeof ctx === 'string') {
    try { return JSON.parse(ctx); } catch (error) { return {}; }
  }
  return {};
}

function gaPick() {
  for (var i = 0; i < arguments.length; i += 1) {
    var value = arguments[i];
    if (value !== null && value !== undefined && String(value).trim() !== '') return value;
  }
  return '';
}

function gaClean(value) {
  var text = value === null || value === undefined ? '' : String(value);
  text = text.replace(/<[^>]*>/g, ' ');
  text = text.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return text.replace(/\s+/g, ' ').trim();
}

function gaClip(text, max) {
  var value = gaStr(text);
  if (!max || value.length <= max) return value;
  return value.slice(0, max - 1) + '…';
}

function gaQuery(params) {
  if (!params) return '';
  var parts = [];
  var keys = Object.keys(params);
  for (var i = 0; i < keys.length; i += 1) {
    var value = params[keys[i]];
    if (value === null || value === undefined || value === '') continue;
    parts.push(encodeURIComponent(keys[i]) + '=' + encodeURIComponent(String(value)));
  }
  return parts.join('&');
}

function gaStoreGet(key) {
  try {
    if (typeof Widget !== 'undefined' && Widget && Widget.storage && typeof Widget.storage.get === 'function') {
      var value = Widget.storage.get(key);
      if (value === null || value === undefined) return '';
      return typeof value === 'string' ? value : String(value);
    }
  } catch (error) { return ''; }
  return '';
}

function gaStoreSet(key, value) {
  try {
    if (typeof Widget !== 'undefined' && Widget && Widget.storage && typeof Widget.storage.set === 'function') {
      Widget.storage.set(key, String(value));
    }
  } catch (error) { return; }
}

function gaResponseText(result) {
  if (result === null || result === undefined) return '';
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    if (typeof result.data === 'string') return result.data;
    if (result.data !== undefined && result.data !== null) {
      try { return JSON.stringify(result.data); } catch (error) { return String(result.data); }
    }
    if (typeof result.body === 'string') return result.body;
    if (typeof result.text === 'string') return result.text;
    if (typeof result.content === 'string') return result.content;
  }
  return String(result);
}

function gaCount(n) {
  n = gaInt(n, 0);
  if (!n) return '';
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(n);
}

function gaDurationText(sec) {
  var s = gaInt(sec, 0);
  if (s <= 0) return '';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  if (h > 0) return h + '小时' + (m ? m + '分' : '');
  return m + '分钟';
}

function gaClock(sec) {
  var s = gaInt(sec, 0);
  if (s <= 0) return '';
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  var pad = function (v) { return v < 10 ? '0' + v : String(v); };
  return pad(h) + ':' + pad(m) + ':' + pad(r);
}

function gaYear(value) {
  var m = /^(\d{4})/.exec(gaStr(value));
  return m ? gaInt(m[1], 0) : 0;
}

// ==================== 域名 / 中转 ====================

function gaHost() {
  var host = GETAV_STATE.host;
  if (host) return host.replace(/\/+$/, '');
  return GETAV_HOST_DEFAULT;
}

function gaInit() {
  if (GETAV_STATE.inited) return;
  GETAV_STATE.inited = true;
  var host = gaStoreGet('getav_host');
  if (host && !GETAV_STATE.host) GETAV_STATE.host = host;
  var relay = gaStoreGet('getav_relay');
  if (relay && !GETAV_STATE.relay) GETAV_STATE.relay = relay;
  var mode = gaStoreGet('getav_mode');
  if (mode && !GETAV_STATE.mode) GETAV_STATE.mode = mode;
}

function gaApplyOverride(args) {
  if (!args) return;
  var params = args.params && typeof args.params === 'object' ? args.params : {};
  var config = args.config && typeof args.config === 'object' ? args.config : {};
  var settings = args.settings && typeof args.settings === 'object' ? args.settings : {};

  var host = gaStr(gaPick(params.host, config.host, settings.host, args.host)).trim();
  if (host) {
    if (!/^https?:\/\//i.test(host)) host = 'https://' + host;
    GETAV_STATE.host = host.replace(/\/+$/, '');
    gaStoreSet('getav_host', GETAV_STATE.host);
  }

  var relay = gaStr(gaPick(params.relay, config.relay, settings.relay, args.relay)).trim();
  if (relay) {
    if (!/^https?:\/\//i.test(relay)) relay = 'https://' + relay;
    GETAV_STATE.relay = relay.replace(/\/+$/, '');
    gaStoreSet('getav_relay', GETAV_STATE.relay);
  }
}

function gaCustomRelayUrl(relay, url) {
  if (relay.indexOf('{url}') >= 0) return relay.replace(/\{url\}/g, encodeURIComponent(url));
  if (relay.indexOf('{raw}') >= 0) return relay.replace(/\{raw\}/g, url);
  if (relay.indexOf('?') >= 0) return relay + '&url=' + encodeURIComponent(url);
  return relay + '?url=' + encodeURIComponent(url);
}

function gaRelayAttempts(url) {
  var list = [];
  if (GETAV_STATE.relay) {
    list.push({ id: 'relay:custom', url: gaCustomRelayUrl(GETAV_STATE.relay, url), relay: true });
  }
  list.push({ id: 'relay:jina', url: 'https://r.jina.ai/' + url, relay: true });
  list.push({ id: 'relay:allorigins', url: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url), relay: true });
  list.push({ id: 'relay:codetabs', url: 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(url), relay: true });
  return list;
}

// ==================== HTTP ====================

function gaRequestHeaders() {
  return {
    'User-Agent': GETAV_UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': gaHost() + '/zh'
  };
}

function gaPlayHeaders() {
  return {
    'User-Agent': GETAV_UA,
    'Referer': gaHost() + '/zh'
  };
}

function gaHttpGetRaw(target, timeout) {
  var seconds = Math.max(3, gaInt(timeout, GETAV_TIMEOUT));
  var headers = gaRequestHeaders();
  var options = { headers: headers, timeout: seconds };
  var message = '';

  if (typeof Widget !== 'undefined' && Widget && Widget.http) {
    try {
      if (typeof Widget.http.request === 'function') {
        options.method = 'GET';
        return gaResponseText(Widget.http.request(target, options));
      }
    } catch (error) { message = gaStr(error && error.message || error); }
    try {
      if (typeof Widget.http.get === 'function') {
        return gaResponseText(Widget.http.get(target, options));
      }
    } catch (error) { message = gaStr(error && error.message || error); }
  }
  if (typeof $http !== 'undefined' && $http) {
    try {
      if (typeof $http.request === 'function') {
        options.method = 'GET';
        return gaResponseText($http.request(target, options));
      }
    } catch (error) { message = gaStr(error && error.message || error); }
    try {
      if (typeof $http.get === 'function') {
        return gaResponseText($http.get(target, options));
      }
    } catch (error) { message = gaStr(error && error.message || error); }
  }
  if (typeof $fetch !== 'undefined' && $fetch) {
    try {
      if (typeof $fetch.get === 'function') {
        return gaResponseText($fetch.get(target, options));
      }
    } catch (error) { message = gaStr(error && error.message || error); }
  }
  if (typeof require === 'function') {
    try {
      var childProcess = require('child_process');
      var args = ['-L', '--compressed', '-sS', '-m', String(seconds)];
      var keys = Object.keys(headers);
      for (var i = 0; i < keys.length; i += 1) {
        args.push('-H', keys[i] + ': ' + headers[keys[i]]);
      }
      args.push(target);
      return childProcess.execFileSync('curl', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 12 });
    } catch (error) {
      message = gaStr(error && error.message || error);
    }
  }
  throw new Error(message || '当前环境没有可用的 HTTP 能力');
}

function gaIsChallenge(text) {
  var t = gaStr(text).trim();
  if (!t) return true;
  var head = t.slice(0, 3000);
  if (/<html/i.test(head) && /(Just a moment|cf-challenge|challenge-platform|Attention Required|cf-browser-verification|Enable JavaScript and cookies)/i.test(head)) return true;
  if (/^(Just a moment|Attention Required|Sorry, you have been blocked)/i.test(head)) return true;
  return false;
}

function gaParseJson(text) {
  var raw = gaStr(text).replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  var candidates = [raw];
  var mark = raw.indexOf('Markdown Content:');
  if (mark >= 0) candidates.push(raw.slice(mark + 'Markdown Content:'.length).trim());
  var brace = raw.indexOf('{');
  if (brace > 0) candidates.push(raw.slice(brace).trim());
  for (var i = 0; i < candidates.length; i += 1) {
    var c = candidates[i];
    if (!c) continue;
    try { return JSON.parse(c); } catch (error) { }
    var last = c.lastIndexOf('}');
    if (last > 0) {
      try { return JSON.parse(c.slice(0, last + 1)); } catch (error2) { }
    }
  }
  return null;
}

function gaSetMode(mode) {
  if (!mode) return;
  if (GETAV_STATE.mode === mode) return;
  GETAV_STATE.mode = mode;
  gaStoreSet('getav_mode', mode);
}

function gaApiGet(path, useCache) {
  gaInit();
  var url = gaHost() + path;
  if (useCache) {
    var cached = GETAV_STATE.cache[path];
    if (cached && Date.now() - cached.ts < GETAV_LIST_TTL) return cached.value;
  }

  var attempts = [];
  var saved = GETAV_STATE.mode;
  var direct = { id: 'direct', url: url, relay: false };
  var relays = gaRelayAttempts(url);

  if (saved === 'direct') {
    attempts.push(direct);
  } else if (saved && saved.indexOf('relay:') === 0) {
    for (var r = 0; r < relays.length; r += 1) {
      if (relays[r].id === saved) attempts.push(relays[r]);
    }
  }
  if (!attempts.length) attempts.push(direct);
  for (var i = 0; i < relays.length; i += 1) {
    if (attempts.indexOf(relays[i]) < 0) attempts.push(relays[i]);
  }
  if (attempts.indexOf(direct) < 0 && saved !== 'direct') attempts.push(direct);

  var lastError = '';
  for (var a = 0; a < attempts.length; a += 1) {
    var item = attempts[a];
    var text = '';
    try {
      text = gaHttpGetRaw(item.url, item.relay ? GETAV_TIMEOUT_RELAY : GETAV_TIMEOUT);
    } catch (error) {
      lastError = '请求失败';
      continue;
    }
    if (!text) { lastError = '空响应'; continue; }
    if (gaIsChallenge(text)) { lastError = '被站点校验拦截'; continue; }
    var json = gaParseJson(text);
    if (!json || typeof json !== 'object') { lastError = '返回不是 JSON'; continue; }
    gaSetMode(item.id);
    if (json.success === false) {
      GETAV_STATE.lastError = gaStr(json.message || (json.error && json.error.message) || '接口返回失败');
      throw new Error('GetAV：' + GETAV_STATE.lastError);
    }
    if (useCache) GETAV_STATE.cache[path] = { ts: Date.now(), value: json };
    return json;
  }
  lastError = lastError || '未知';
  GETAV_STATE.lastError = lastError;
  throw new Error('GetAV 接口请求失败（' + lastError + '）');
}

// ==================== 站点接口 ====================

function gaList(options) {
  options = options || {};
  var params = {
    page: Math.max(1, gaInt(options.page, 1)),
    limit: Math.max(1, Math.min(60, gaInt(options.limit, GETAV_PAGE_SIZE)))
  };
  if (options.category) params.category = options.category;
  if (options.sortBy) params.sortBy = options.sortBy;
  if (options.genre) params.genre = options.genre;
  if (options.star) params.star = options.star;
  var json = gaApiGet('/api/movies?' + gaQuery(params), !options.noCache);
  var data = (json && json.data) || {};
  var movies = data.movies && Object.prototype.toString.call(data.movies) === '[object Array]' ? data.movies : [];
  return {
    movies: movies,
    total: gaInt(data.total, movies.length),
    page: gaInt(data.page, params.page),
    limit: gaInt(data.limit, params.limit),
    totalPages: gaInt(data.totalPages, 1)
  };
}

function gaSearchApi(keyword, page) {
  var json = gaApiGet('/api/search?' + gaQuery({
    q: keyword,
    locale: GETAV_LOCALE,
    page: Math.max(1, gaInt(page, 1))
  }));
  var data = (json && json.data) || {};
  var movies = data.movies && Object.prototype.toString.call(data.movies) === '[object Array]' ? data.movies : [];
  return {
    movies: movies,
    total: gaInt(data.total, movies.length),
    page: gaInt(data.page, gaInt(page, 1)),
    totalPages: gaInt(data.totalPages, 1)
  };
}

function gaMovie(id) {
  var code = gaStr(id).trim();
  if (!code) throw new Error('GetAV：内容标识为空');
  var cached = GETAV_STATE.details[code];
  if (cached && Date.now() - cached.ts < GETAV_DETAIL_TTL && cached.raw) return cached.raw;
  var json = gaApiGet('/api/movies/' + encodeURIComponent(code), false);
  var raw = (json && json.data) || json;
  if (!raw || !raw.id) throw new Error('GetAV：内容不存在');
  GETAV_STATE.details[code] = { ts: Date.now(), raw: raw };
  if (GETAV_STATE.detailOrder.indexOf(code) < 0) GETAV_STATE.detailOrder.push(code);
  while (GETAV_STATE.detailOrder.length > 40) {
    var oldest = GETAV_STATE.detailOrder.shift();
    delete GETAV_STATE.details[oldest];
  }
  return raw;
}

function gaGenres(limit) {
  var path = '/api/genres?limit=' + gaInt(limit, 30) + '&sort=popular&locale=' + GETAV_LOCALE;
  var json = gaApiGet(path, true);
  var data = (json && json.data) || {};
  return data.genres && Object.prototype.toString.call(data.genres) === '[object Array]' ? data.genres : [];
}

function gaGenreInfo(id) {
  var json = gaApiGet('/api/genres/' + encodeURIComponent(gaStr(id)), true);
  return (json && json.data) || {};
}

function gaStars(limit) {
  var json = gaApiGet('/api/stars?page=1&limit=' + gaInt(limit, 24) + '&sort=popular', true);
  var data = (json && json.data) || {};
  return data.stars && Object.prototype.toString.call(data.stars) === '[object Array]' ? data.stars : [];
}

function gaStarInfo(id) {
  var json = gaApiGet('/api/stars/' + encodeURIComponent(gaStr(id)), true);
  return (json && json.data) || {};
}

// ==================== 图片 ====================

function gaStaticUrl(path) {
  var value = gaStr(path).trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  return GETAV_STATIC + (value.charAt(0) === '/' ? value : '/' + value);
}

function gaCover(raw) {
  if (!raw) return '';
  if (raw.img && /^https?:\/\//i.test(gaStr(raw.img))) return gaStr(raw.img);
  var local = gaPick(raw.localImg, raw.localImgUrl, raw.cover);
  if (local) return gaStaticUrl(local);
  if (raw.img) return gaStaticUrl(raw.img);
  return '';
}

// ==================== 条目 ====================

function gaErrorItem(message) {
  var text = gaClean(message || '未知错误');
  var brief = gaClip(text, 60);
  return {
    id: 'getav-error',
    itemId: 'getav-error',
    title: '加载失败 · 点开看说明',
    name: '加载失败 · 点开看说明',
    type: 'movie',
    mediaType: 'movie',
    poster: '',
    cover: '',
    backdrop: '',
    imageHeaders: {},
    subtitle: brief,
    description: brief,
    overview: brief,
    badges: ['错误'],
    itemAspectRatio: '16:9',
    imageOrientation: 'landscape',
    imageFit: 'fit',
    action: { type: 'detail', itemId: 'getav-error', id: 'getav-error', title: '加载失败' },
    providerIds: { getav: 'error' }
  };
}

function gaGenreNames(raw) {
  var out = [];
  var list = raw && raw.genres;
  if (!list || Object.prototype.toString.call(list) !== '[object Array]') return out;
  for (var i = 0; i < list.length; i += 1) {
    var g = list[i];
    var name = gaClean(g && typeof g === 'object' ? gaPick(g.name, g.originalName) : g);
    if (name && out.indexOf(name) < 0) out.push(name);
  }
  return out;
}

function gaStarNames(raw) {
  var out = [];
  var list = raw && raw.stars;
  if (!list || Object.prototype.toString.call(list) !== '[object Array]') return out;
  for (var i = 0; i < list.length; i += 1) {
    var s = list[i];
    var name = gaClean(s && typeof s === 'object' ? gaPick(s.name, s.originalName) : s);
    if (name && out.indexOf(name) < 0) out.push(name);
  }
  return out;
}

function gaVodItem(raw) {
  if (!raw) return gaErrorItem('数据为空');
  var id = gaStr(raw.id).trim();
  var title = gaClean(raw.title) || ('GetAV ' + id);
  var poster = gaCover(raw);
  var bits = [];
  var date = gaStr(raw.date).slice(0, 10);
  if (date) bits.push(date);
  var seconds = gaInt(gaPick(raw.videoLength, raw.durationSeconds), 0);
  if (seconds) bits.push(gaDurationText(seconds));
  if (raw.views) bits.push('观看 ' + gaCount(raw.views));
  if (raw.likes) bits.push('赞 ' + gaCount(raw.likes));
  if (raw.is4k) bits.push('4K');
  if (raw.isUncensored) bits.push('无码');
  if (raw.isCracked) bits.push('去码');
  var overview = gaClip(gaClean(gaPick(raw.description, raw.plot, raw.title)), 260);
  var year = gaYear(raw.date);

  return {
    id: id,
    itemId: id,
    title: title,
    name: title,
    type: 'movie',
    mediaType: 'movie',
    poster: poster,
    cover: poster,
    backdrop: poster,
    thumb: poster,
    imageHeaders: gaPlayHeaders(),
    posterHeaders: gaPlayHeaders(),
    backdropHeaders: gaPlayHeaders(),
    subtitle: bits.join(' / '),
    description: overview,
    overview: overview,
    year: year,
    badges: bits.slice(0, 3),
    remarks: bits.join(' · '),
    status: bits.join(' · '),
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill',
    action: {
      type: 'detail',
      itemId: id,
      id: id,
      title: title,
      itemAspectRatio: '2:3',
      imageOrientation: 'portrait'
    },
    providerIds: { getav: id }
  };
}

// ==================== 片源 ====================

function gaSourceKind(type) {
  var t = gaStr(type).toLowerCase();
  var mPart = /_part(\d+)$/i.exec(t);
  var part = mPart ? gaInt(mPart[1], 1) : 1;
  var base = t.replace(/_part\d+$/i, '');
  var mQ = /_(4k|\d{3,4}p)$/i.exec(base);
  var quality = mQ ? mQ[1].toLowerCase() : '';
  var kind = mQ ? base.slice(0, base.length - mQ[0].length) : base;
  return { kind: kind || 'raw', quality: quality, part: part };
}

function gaKindLabel(kind) {
  if (kind === 'raw') return '原版';
  if (kind === 'cn') return '中文字幕';
  if (kind.indexOf('uc') === 0) return '无码';
  if (kind === '4k') return '4K';
  return kind ? kind.toUpperCase() : '线路';
}

function gaKindRank(kind) {
  if (kind === 'raw') return 1;
  if (kind.indexOf('uc') === 0) return 2;
  if (kind === 'cn') return 3;
  return 4;
}

function gaQualityRank(quality) {
  var q = gaStr(quality).toLowerCase();
  if (q === '4k') return 10;
  if (q === '1080p') return 9;
  if (q === '720p') return 8;
  if (q === '480p') return 7;
  if (q === '360p') return 6;
  if (q === '240p') return 5;
  return 0;
}

function gaQualityLabel(quality) {
  var q = gaStr(quality).toLowerCase();
  if (!q) return '';
  if (q === '4k') return '4K';
  return q.toUpperCase();
}

function gaVideoLines(raw) {
  var out = [];
  if (!raw) return out;
  var list = raw.videoSources;
  if (list && Object.prototype.toString.call(list) === '[object Array]') {
    for (var i = 0; i < list.length; i += 1) {
      var src = list[i];
      if (!src || typeof src !== 'object') continue;
      var url = gaNormalizePlayUrl(gaStr(src.url).trim());
      if (!url) continue;
      var parsed = gaSourceKind(src.type);
      var qualityLabel = gaQualityLabel(parsed.quality);
      var kindLabel = gaKindLabel(parsed.kind);
      var name = kindLabel + (qualityLabel ? ' · ' + qualityLabel : '');
      if (parsed.part > 1) name += ' · 第' + parsed.part + '段';
      out.push({
        name: name,
        desc: gaStr(src.source),
        url: url,
        kind: 'hls',
        quality: qualityLabel,
        part: parsed.part,
        priority: gaInt(src.priority, 0),
        rank: gaKindRank(parsed.kind),
        qrank: gaQualityRank(parsed.quality)
      });
    }
  }
  // 兜底：详情里直接给的 m3u8 字段
  var fallbacks = [
    { field: 'localM3u8Path', label: '原版' },
    { field: 'localM3u8PathCn', label: '中文字幕' },
    { field: 'localM3u8PathUc', label: '无码' },
    { field: 'localM3u8Path4k', label: '4K' }
  ];
  for (var f = 0; f < fallbacks.length; f += 1) {
    var value = gaNormalizePlayUrl(gaStr(raw[fallbacks[f].field]).trim());
    if (!value) continue;
    var dup = false;
    for (var d = 0; d < out.length; d += 1) {
      if (out[d].url === value) { dup = true; break; }
    }
    if (dup) continue;
    out.push({
      name: fallbacks[f].label,
      desc: '',
      url: value,
      kind: 'hls',
      quality: fallbacks[f].label === '4K' ? '4K' : '',
      part: 1,
      priority: 0,
      rank: f,
      qrank: fallbacks[f].label === '4K' ? 10 : 0
    });
  }
  out.sort(function (a, b) {
    if (a.part !== b.part) return a.part - b.part;
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (b.qrank !== a.qrank) return b.qrank - a.qrank;
    return b.priority - a.priority;
  });
  return out;
}

function gaEncodeVersion(code, index) {
  return ['getav', gaStr(code), gaStr(index === undefined || index === null ? 0 : index)].join('|');
}

function gaDecodeVersion(value) {
  var parts = gaStr(value).split('|');
  if (parts[0] !== 'getav') return {};
  return { itemId: parts[1] || '', index: parts[2] || '' };
}

// GetAV 的 HLS 索引以 index.txt 下发，正文其实是标准 m3u8
// （Content-Type: application/vnd.apple.mpegurl）。很多播放器内核按 URL 后缀
// 判断流类型，看到 .txt 就不当 HLS 处理，导致“别的都正常、就是没法播放”。
// 实测同一签名把 index.txt 换成 index.m3u8 仍返回 200，因此这里统一改写。
function gaNormalizePlayUrl(url) {
  var value = gaStr(url).trim();
  if (!value) return value;
  return value.replace(/(\/index)\.txt(?=\?|$)/i, '$1.m3u8');
}

// 站点把 HLS 的分片伪装成 .woff2、密钥伪装成 .woff 来绕防盗链。
// 很多播放器内核（IJKPlayer / ffmpeg 系）按分片扩展名白名单放行，
// 看到 .woff2 会直接拒绝，导致「别的都正常、就是没法播」。
// 这里抓取索引内容，把分片/密钥路径改写成标准 .ts，并通过 playlistText 内联交给播放器。
// 注意：抓取较慢（~1MB），播放器会反复调用 resolvePlayback，必须缓存，否则陷入「转圈循环」。
var GA_PLAYLIST_CACHE = {};          // 内存缓存（同一 JS 上下文内命中）
var GA_PLAYLIST_CACHE_KEY = 'getav_pl_cache_v2';

function gaPlaylistCacheLoad() {
  try {
    var raw = gaStoreGet(GA_PLAYLIST_CACHE_KEY);
    if (raw) {
      var obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        var keys = Object.keys(obj);
        for (var i = 0; i < keys.length; i += 1) {
          if (!GA_PLAYLIST_CACHE[keys[i]]) GA_PLAYLIST_CACHE[keys[i]] = obj[keys[i]];
        }
      }
    }
  } catch (error) { /* ignore */ }
}

function gaPlaylistCacheSave(key, value) {
  GA_PLAYLIST_CACHE[key] = value;
  try {
    // storage 容量有限，只保留最近 6 条，避免超额
    var snapshot = {};
    snapshot[key] = value;
    var others = Object.keys(GA_PLAYLIST_CACHE);
    for (var i = others.length - 1; i >= 0 && Object.keys(snapshot).length < 6; i -= 1) {
      var k = others[i];
      if (k !== key && GA_PLAYLIST_CACHE[k]) snapshot[k] = GA_PLAYLIST_CACHE[k];
    }
    gaStoreSet(GA_PLAYLIST_CACHE_KEY, JSON.stringify(snapshot));
  } catch (error) { /* ignore */ }
}

function gaFetchPlaylistText(url) {
  var headers = gaPlayHeaders();
  var options = { headers: headers, timeout: GETAV_TIMEOUT };
  var text = '';
  try {
    if (typeof Widget !== 'undefined' && Widget && Widget.http) {
      if (typeof Widget.http.get === 'function') text = gaResponseText(Widget.http.get(url, options));
      else if (typeof Widget.http.request === 'function') {
        options.method = 'GET';
        text = gaResponseText(Widget.http.request(url, options));
      }
    }
  } catch (error) { text = ''; }
  if (!text && typeof $http !== 'undefined' && $http) {
    try {
      if (typeof $http.get === 'function') text = gaResponseText($http.get(url, options));
      else if (typeof $http.request === 'function') {
        options.method = 'GET';
        text = gaResponseText($http.request(url, options));
      }
    } catch (error) { text = ''; }
  }
  if (!text && typeof $fetch !== 'undefined' && $fetch && typeof $fetch.get === 'function') {
    try { text = gaResponseText($fetch.get(url, options)); } catch (error) { text = ''; }
  }
  var result = (text && /^\s*#EXTM3U/m.test(text)) ? text : '';
  return result;
}

function gaAbsUrl(base, ref) {
  var value = gaStr(ref).trim();
  if (!value) return value;
  if (/^https?:\/\//i.test(value)) return value;
  try {
    if (typeof URL !== 'undefined') return new URL(value, base).toString();
  } catch (error) { /* fall through */ }
  if (value.charAt(0) === '/') {
    var m = /^(https?:\/\/[^/]+)/i.exec(base);
    return (m ? m[1] : '') + value;
  }
  var baseNoQuery = base.split('?')[0];
  var slash = baseNoQuery.lastIndexOf('/');
  return (slash >= 0 ? baseNoQuery.slice(0, slash + 1) : '') + value;
}

// 把伪装扩展名的分片/密钥改写成标准 .ts，并把相对路径绝对化。
function gaRewritePlaylist(text, baseUrl) {
  var value = gaStr(text);
  if (!value) return '';
  var lines = value.split(/\r?\n/);
  var out = [];
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];
    // 分片绝对路径行
    if (/^\/cdn\//.test(line) || /^https?:\/\//i.test(line)) {
      var abs = gaAbsUrl(baseUrl, line);
      abs = abs.replace(/\.woff2(?=\?|$)/i, '.ts').replace(/\.woff(?=\?|$)/i, '.ts');
      out.push(abs);
      continue;
    }
    // KEY 行：把 URI="..." 里的路径绝对化并改 .ts
    if (/^#EXT-X-KEY\b/i.test(line)) {
      line = line.replace(/(URI\s*=\s*)(["'])([^"']+)(\2)/i, function (all, k, q, uri, q2) {
        var abs = gaAbsUrl(baseUrl, uri);
        abs = abs.replace(/\.woff2(?=\?|$)/i, '.ts').replace(/\.woff(?=\?|$)/i, '.ts');
        return k + q + abs + q2;
      });
      line = line.replace(/(URI\s*=\s*)([^",\s]+)/i, function (all, k, uri) {
        if (/^["']/.test(uri)) return all;
        var abs = gaAbsUrl(baseUrl, uri);
        abs = abs.replace(/\.woff2(?=\?|$)/i, '.ts').replace(/\.woff(?=\?|$)/i, '.ts');
        return k + abs;
      });
      out.push(line);
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function gaPlayback(url, line, inlinePlaylist) {
  var headers = gaPlayHeaders();
  var playUrl = gaNormalizePlayUrl(url);
  var result = {
    url: playUrl,
    videoUrl: playUrl,
    playUrl: playUrl,
    container: 'm3u8',
    headers: headers,
    header: headers,
    Header: headers,
    title: line ? line.name : '',
    quality: line ? (line.quality || line.name) : '',
    isLive: false,
    streamKind: 'vod'
  };
  // 有内联改写后的清单时交给播放器直接使用，绕开 .woff2 分片扩展名限制。
  if (inlinePlaylist) {
    result.playlistText = inlinePlaylist;
    result.playlistBaseURL = playUrl;
    result.normalizePlaylistSegments = true;
    result.decryptPlaylistSegments = false;
  }
  return result;
}

// ==================== 详情 ====================

function gaBuildDetail(raw) {
  var item = gaVodItem(raw);
  var code = gaStr(raw.id).trim();
  var lines = gaVideoLines(raw);
  var genreNames = gaGenreNames(raw);
  var starNames = gaStarNames(raw);
  var seconds = gaInt(gaPick(raw.videoLength, raw.durationSeconds), 0);
  var overview = gaClean(gaPick(raw.description, raw.plot, raw.titleEn));

  var episodes = [{
    id: code,
    nid: code,
    episodeId: code,
    title: '正片',
    name: '正片',
    index: 1,
    episodeNumber: 1,
    seasonNumber: 1,
    overview: gaClip(overview, 200),
    action: {
      type: 'play',
      itemId: code,
      seasonId: 's1',
      episodeId: code,
      versionId: gaEncodeVersion(code, 0),
      title: item.title + ' 正片'
    }
  }];

  var facts = [];
  var pushFact = function (title, value) {
    var text = gaClean(value);
    if (text) facts.push({ title: title, value: text });
  };
  pushFact('番号', code);
  pushFact('发行日期', gaStr(raw.date).slice(0, 10));
  pushFact('时长', gaClock(seconds) || gaDurationText(seconds));
  pushFact('评分', raw.rating ? gaStr(raw.rating) : '');
  pushFact('观看', raw.viewCount ? gaCount(raw.viewCount) : '');
  pushFact('点赞', raw.likeCount ? gaCount(raw.likeCount) : '');
  pushFact('导演', raw.director && raw.director.name ? raw.director.name : '');
  pushFact('片商', raw.publisher && raw.publisher.name ? raw.publisher.name : '');
  pushFact('发行商', raw.producer && raw.producer.name ? raw.producer.name : '');
  pushFact('演员', starNames.join(' / '));
  pushFact('题材', genreNames.join(' / '));
  pushFact('字幕', raw.subtitles && raw.subtitles.length ? '共 ' + raw.subtitles.length + ' 条' : '');

  var cast = [];
  var starList = raw.stars && Object.prototype.toString.call(raw.stars) === '[object Array]' ? raw.stars : [];
  for (var i = 0; i < starList.length; i += 1) {
    var s = starList[i];
    var sName = gaClean(s && typeof s === 'object' ? gaPick(s.name, s.originalName) : s);
    if (!sName) continue;
    cast.push({
      id: s && s.id ? gaStr(s.id) : '',
      name: sName,
      role: '演员',
      avatar: s && s.localAvatar ? gaStaticUrl(s.localAvatar) : ''
    });
  }

  var crew = [];
  if (raw.director && raw.director.name) {
    crew.push({ id: gaStr(raw.director.id), name: gaClean(raw.director.name), role: '导演' });
  }
  if (raw.publisher && raw.publisher.name) {
    crew.push({ id: gaStr(raw.publisher.id), name: gaClean(raw.publisher.name), role: '片商' });
  }

  var recommendations = [];
  var related = raw.relatedMovies && Object.prototype.toString.call(raw.relatedMovies) === '[object Array]' ? raw.relatedMovies : [];
  for (var r = 0; r < related.length && r < 12; r += 1) {
    recommendations.push(gaVodItem(related[r]));
  }

  return {
    pageType: 'detail',
    id: code,
    itemId: code,
    type: 'movie',
    mediaType: 'movie',
    title: item.title,
    name: item.title,
    originalTitle: gaClean(gaPick(raw.titleEn, raw.originalTitle, raw.plotEn)),
    poster: item.poster,
    cover: item.poster,
    backdrop: item.poster,
    thumb: item.poster,
    imageHeaders: gaPlayHeaders(),
    posterHeaders: gaPlayHeaders(),
    backdropHeaders: gaPlayHeaders(),
    detailImageAspectRatio: '2:3',
    imageAspectRatio: '2:3',
    posterAspectRatio: '2:3',
    overview: overview || item.overview,
    year: item.year,
    genres: genreNames.slice(0, 12),
    countries: ['日本'],
    languages: ['日语'],
    cast: cast,
    crew: crew,
    facts: facts,
    seasons: [{
      id: 's1',
      title: '播放',
      index: 1,
      episodes: episodes
    }],
    recommendations: recommendations,
    resourceSummary: {
      versionCount: lines.length,
      episodeCount: episodes.length,
      defaultVersionId: gaEncodeVersion(code, 0)
    },
    sourceUrl: gaHost() + '/zh/videos/' + encodeURIComponent(code.toLowerCase()),
    source: GETAV_ID,
    providerIds: { getav: code },
    rawEpisodes: episodes
  };
}

// ==================== 清单 ====================

function getManifest() {
  return {
    id: GetAVMetadata.id,
    name: GetAVMetadata.name,
    title: GetAVMetadata.title,
    version: GetAVMetadata.version,
    author: GetAVMetadata.author,
    logo: GetAVMetadata.logo,
    icon: GetAVMetadata.icon,
    site: GetAVMetadata.site,
    description: GetAVMetadata.description,
    capabilities: {
      home: true,
      category: true,
      detail: true,
      search: true,
      resourceVersions: true,
      playback: true,
      aggregation: true,
      resourceMatching: true,
      resourceMatch: {
        enabled: true,
        parameters: ['title', 'originalTitle', 'alternativeTitles', 'year', 'mediaType']
      }
    },
    aggregation: {
      search: true,
      resourceMatching: true
    },
    parameters: [
      {
        name: 'host',
        title: 'API 域名（可选）',
        type: 'input',
        value: '',
        required: false,
        description: '留空默认 https://getav.co；也可以填 https://getav.net。'
      },
      {
        name: 'relay',
        title: '中转地址（可选）',
        type: 'input',
        value: '',
        required: false,
        description: '站点有 Cloudflare 校验，直连被挡时会自动尝试内置公共中转。要更稳就填自己的 Worker/反代地址，支持 {url} 占位或自动追加 ?url=。'
      }
    ]
  };
}

// ==================== 首页 ====================

function gaCategoryAction(sectionId, title) {
  return {
    type: 'category',
    id: sectionId,
    pageId: sectionId,
    title: title,
    contentType: 'mixed',
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill'
  };
}

function gaChannelEntry(entry) {
  var title = gaStr(entry.title);
  var poster = gaStr(entry.poster);
  return {
    id: 'getav-channel-' + gaStr(entry.id).replace(/[:]/g, '-'),
    itemId: entry.id,
    title: title,
    name: title,
    subtitle: gaStr(entry.subtitle),
    description: gaStr(entry.description) || ('浏览 GetAV · ' + title),
    overview: gaStr(entry.description) || ('浏览 GetAV · ' + title),
    type: 'collection',
    mediaType: 'mixed',
    poster: poster,
    cover: poster,
    backdrop: poster,
    imageHeaders: gaPlayHeaders(),
    previewItems: [],
    badges: [title],
    rank: entry.rank,
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill',
    action: gaCategoryAction(entry.id, title)
  };
}

function gaChannelEntries() {
  var entries = [];
  for (var i = 0; i < GETAV_CHANNELS.length; i += 1) {
    entries.push(gaChannelEntry({
      id: GETAV_CHANNELS[i].id,
      title: GETAV_CHANNELS[i].title,
      subtitle: GETAV_CHANNELS[i].subtitle,
      rank: i + 1
    }));
  }
  return entries;
}

function gaGenreEntries() {
  var genres = gaGenres(12);
  var entries = [];
  for (var i = 0; i < genres.length; i += 1) {
    var g = genres[i];
    if (!g || !g.id) continue;
    entries.push(gaChannelEntry({
      id: 'getav:genre:' + gaStr(g.id),
      title: gaClean(g.name) || ('题材 ' + g.id),
      subtitle: g.movieCount ? gaCount(g.movieCount) + ' 部' : '题材',
      description: 'GetAV 题材：' + (gaClean(g.name) || g.id),
      rank: i + 1
    }));
  }
  return entries;
}

function gaStarEntries() {
  var stars = gaStars(18);
  var entries = [];
  for (var i = 0; i < stars.length; i += 1) {
    var s = stars[i];
    if (!s || !s.id) continue;
    var name = gaClean(gaPick(s.name, s.originalName));
    if (!name) continue;
    entries.push(gaChannelEntry({
      id: 'getav:star:' + gaStr(s.id),
      title: name,
      subtitle: s.movieCount ? gaCount(s.movieCount) + ' 部' : '演员',
      description: 'GetAV 演员：' + name,
      poster: s.localAvatar ? gaStaticUrl(s.localAvatar) : '',
      rank: i + 1
    }));
  }
  return entries;
}

function getHome(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var hot = [];
  try {
    hot = gaList({ category: 'hot', sortBy: 'daily', page: 1, limit: 12 }).movies;
  } catch (error) {
    hot = [];
    GETAV_STATE.lastError = gaStr(error && error.message || error);
  }
  var hero = [];
  for (var i = 0; i < hot.length && i < 8; i += 1) {
    var copy = {};
    var keys = Object.keys(hot[i]);
    for (var k = 0; k < keys.length; k += 1) copy[keys[k]] = hot[i][keys[k]];
    var mapped = gaVodItem(copy);
    mapped.rank = i + 1;
    hero.push(mapped);
  }

  var sections = [
    {
      id: 'getav-hot',
      title: '热门视频',
      style: 'discover.ranked',
      contentType: 'mixed',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-hot', sectionId: 'getav-hot', title: '热门视频' },
      moreAction: gaCategoryAction('getav:hot', '热门视频'),
      items: []
    },
    {
      id: 'getav-latest',
      title: '最新更新',
      style: 'discover.posterCompact',
      contentType: 'mixed',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-latest', sectionId: 'getav-latest', title: '最新更新' },
      moreAction: gaCategoryAction('getav:latest', '最新更新'),
      items: []
    },
    {
      id: 'getav-new',
      title: '新片上市',
      style: 'discover.spotlight',
      contentType: 'mixed',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-new', sectionId: 'getav-new', title: '新片上市' },
      moreAction: gaCategoryAction('getav:new', '新片上市'),
      items: []
    },
    {
      id: 'getav-channels',
      title: '分区入口',
      style: 'discover.annualWidePreview',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-channels', sectionId: 'getav-channels', title: '分区入口' },
      items: []
    },
    {
      id: 'getav-genres',
      title: '热门题材',
      style: 'discover.editorial',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-genres', sectionId: 'getav-genres', title: '热门题材' },
      items: []
    },
    {
      id: 'getav-stars',
      title: '热门演员',
      style: 'discover.annualWidePreview',
      lazy: true,
      loadAction: { type: 'custom', id: 'getav-stars', sectionId: 'getav-stars', title: '热门演员' },
      items: []
    }
  ];

  return {
    pageType: 'home',
    id: 'getav-home',
    title: GETAV_TITLE,
    logo: GetAVMetadata.logo,
    icon: GetAVMetadata.icon,
    heroAspectRatio: '2:3',
    hero: hero,
    carousel: hero,
    sections: sections
  };
}

function gaSectionItems(sectionId, size) {
  var limit = gaInt(size, 18);
  if (sectionId === 'getav-hot') return gaList({ category: 'hot', sortBy: 'daily', page: 1, limit: limit }).movies.map(gaVodItem);
  if (sectionId === 'getav-latest') return gaList({ sortBy: 'uploadDate', page: 1, limit: limit }).movies.map(gaVodItem);
  if (sectionId === 'getav-new') return gaList({ category: 'new-releases', sortBy: 'releaseDate', page: 1, limit: limit }).movies.map(gaVodItem);
  if (sectionId === 'getav-channels') return gaChannelEntries();
  if (sectionId === 'getav-genres') return gaGenreEntries();
  if (sectionId === 'getav-stars') return gaStarEntries();
  return gaList({ sortBy: 'uploadDate', page: 1, limit: limit }).movies.map(gaVodItem);
}

function getHomeSection(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var sectionId = gaStr(gaPick(args.sectionId, args.id, args.pageId));
  var titles = {
    'getav-hot': '热门视频',
    'getav-latest': '最新更新',
    'getav-new': '新片上市',
    'getav-channels': '分区入口',
    'getav-genres': '热门题材',
    'getav-stars': '热门演员'
  };
  var styles = {
    'getav-hot': 'discover.ranked',
    'getav-latest': 'discover.posterCompact',
    'getav-new': 'discover.spotlight',
    'getav-channels': 'discover.annualWidePreview',
    'getav-genres': 'discover.editorial',
    'getav-stars': 'discover.annualWidePreview'
  };
  var items = [];
  try {
    items = gaSectionItems(sectionId, 18);
  } catch (error) {
    items = [gaErrorItem((error && error.message) || error)];
  }
  return {
    id: sectionId || 'getav-hot',
    title: titles[sectionId] || GETAV_TITLE,
    style: styles[sectionId] || 'discover.posterCompact',
    lazy: false,
    items: items
  };
}

// ==================== 分类 ====================

function gaParseCat(value) {
  var raw = gaStr(value).replace(/^category:/, '').replace(/^getav:/, '').replace(/^getav-/, '');
  var parts = raw.split(':');
  var key = parts[0] || 'latest';
  var param = '';
  if (parts.length > 1) param = parts.slice(1).join(':');
  return { key: key, param: param };
}

function gaCategoryId(value) {
  var parsed = gaParseCat(value);
  if (parsed.key === 'hot' || parsed.key === 'latest' || parsed.key === 'new' ||
    parsed.key === 'censored' || parsed.key === 'uncensored' || parsed.key === 'subtitle' ||
    parsed.key === '4k' || parsed.key === 'hot-weekly' || parsed.key === 'hot-monthly' ||
    parsed.key === 'genre' || parsed.key === 'star') {
    return parsed;
  }
  return { key: 'latest', param: '' };
}

function getCategory(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var parsed = gaCategoryId(gaPick(args.pageId, args.id, args.categoryId, args.typeId));
  var key = parsed.key;
  var page = Math.max(1, gaInt(args.page, 1));
  var size = Math.max(6, Math.min(48, gaInt(args.pageSize, GETAV_PAGE_SIZE)));
  var title = GETAV_CAT_TITLES[key] || GETAV_TITLE;
  var totalPages = 1;
  var items = [];

  try {
    if (key === 'genre' && parsed.param) {
      var ginfo = gaGenreInfo(parsed.param);
      title = gaClean(ginfo.name) || ('题材 ' + parsed.param);
      var gres = gaList({ genre: parsed.param, page: page, limit: size });
      items = gres.movies.map(gaVodItem);
      totalPages = gres.totalPages;
    } else if (key === 'star' && parsed.param) {
      var sinfo = gaStarInfo(parsed.param);
      title = (gaClean(sinfo.name) || '演员') + ' 作品';
      var starQuery = gaPick(sinfo.originalName, sinfo.name);
      var sres = gaList({ star: starQuery, page: page, limit: size });
      items = sres.movies.map(gaVodItem);
      totalPages = sres.totalPages;
    } else {
      var opt = { page: page, limit: size };
      if (key === 'hot') { opt.category = 'hot'; opt.sortBy = 'daily'; }
      else if (key === 'hot-weekly') { opt.category = 'hot'; opt.sortBy = 'weekly'; }
      else if (key === 'hot-monthly') { opt.category = 'hot'; opt.sortBy = 'monthly'; }
      else if (key === 'latest') { opt.sortBy = 'uploadDate'; }
      else if (key === 'new') { opt.category = 'new-releases'; opt.sortBy = 'releaseDate'; }
      else if (key === 'censored') { opt.category = 'censored'; }
      else if (key === 'uncensored') { opt.category = 'uncensored'; }
      else if (key === 'subtitle') { opt.category = 'subtitle'; }
      else if (key === '4k') { opt.category = '4k'; }
      var res = gaList(opt);
      items = res.movies.map(gaVodItem);
      totalPages = res.totalPages;
    }
  } catch (error) {
    items = [gaErrorItem((error && error.message) || error)];
  }

  var idText = 'getav:' + key + (parsed.param ? ':' + parsed.param : '');
  return {
    pageType: 'category',
    id: idText,
    title: title,
    style: 'media.posterGrid',
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill',
    contentType: 'mixed',
    items: items,
    page: page,
    hasMore: page < totalPages,
    sortOptions: [],
    sort: [],
    selectedSortValue: ''
  };
}

// ==================== 详情 / 线路 / 播放 ====================

function gaDiagDetail() {
  var msg = GETAV_STATE.lastError || '上一次请求没有成功';
  return {
    pageType: 'detail',
    id: 'getav-error',
    itemId: 'getav-error',
    type: 'movie',
    mediaType: 'movie',
    title: '加载失败',
    name: '加载失败',
    poster: '',
    cover: '',
    backdrop: '',
    overview: 'GetAV 加载失败：' + msg + '。可以回上一页再试一次，或检查 API 域名 / 中转地址。',
    genres: [],
    cast: [],
    crew: [],
    facts: [{ title: '原因', value: msg }],
    seasons: [],
    recommendations: [],
    resourceSummary: { versionCount: 0, episodeCount: 0, defaultVersionId: '' },
    source: GETAV_ID,
    providerIds: { getav: 'error' },
    rawEpisodes: []
  };
}

function getDetail(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var ident = gaStr(gaPick(args.itemId, args.id, args.vodId)).trim();
  if (ident === 'getav-error') return gaDiagDetail();
  if (!ident) throw new Error('GetAV：详情参数为空');
  var raw = gaMovie(ident);
  return gaBuildDetail(raw);
}

function getResourceVersions(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var decoded = gaDecodeVersion(gaPick(args.versionId, args.id, args.sourceId));
  var code = gaStr(gaPick(args.itemId, args.episodeId, args.nid, decoded.itemId, args.ext && args.ext.vodId)).trim();
  if (!code) return { groups: [] };

  var raw = null;
  try {
    raw = gaMovie(code);
  } catch (error) {
    return { groups: [] };
  }
  var lines = gaVideoLines(raw);
  var versions = [];
  for (var i = 0; i < lines.length; i += 1) {
    var versionId = gaEncodeVersion(code, i);
    versions.push({
      id: versionId,
      title: lines[i].name,
      name: lines[i].name,
      subtitle: lines[i].desc,
      quality: lines[i].quality || '',
      sourceName: GETAV_TITLE,
      availability: 'requiresResolve',
      default: i === 0,
      container: 'm3u8',
      headers: gaPlayHeaders(),
      action: {
        type: 'play',
        itemId: code,
        episodeId: code,
        versionId: versionId,
        title: lines[i].name
      },
      ext: {
        vodId: code,
        index: i,
        url: lines[i].url,
        kind: 'hls'
      }
    });
  }
  return {
    itemId: code,
    seasonId: 's1',
    episodeId: code,
    groups: versions.length ? [{ id: 'getav-lines', title: '线路', versions: versions }] : []
  };
}

function resolvePlayback(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var decoded = gaDecodeVersion(gaPick(args.versionId, args.id, args.sourceId));
  var code = gaStr(gaPick(args.itemId, args.episodeId, args.nid, decoded.itemId, args.ext && args.ext.vodId)).trim();
  var index = gaInt(decoded.index !== undefined && decoded.index !== '' ? decoded.index : gaPick(args.index, args.ext && args.ext.index), 0);
  if (index < 0) index = 0;

  var direct = gaStr(gaPick(args.url, args.playUrl, args.videoUrl, args.ext && args.ext.url)).trim();
  var lines = [];
  if (code) {
    try { lines = gaVideoLines(gaMovie(code)); } catch (error) { lines = []; }
  }
  var usable = [];
  var seen = {};
  for (var i = 0; i < lines.length; i += 1) {
    var url = lines[i].url;
    if (!url || seen[url]) continue;
    seen[url] = true;
    usable.push(lines[i]);
  }

  if (!usable.length) {
    if (!direct) throw new Error('GetAV：没有可用的播放地址');
    return gaPlaybackWithInline(direct, null);
  }
  var selected = usable[index];
  if (!selected) selected = usable[0];
  return gaPlaybackWithInline(selected.url, selected);
}

// 抓取索引 -> 改写伪装分片 -> 内联返回；抓取失败则回退普通 URL 模式。
// 用 rawUrl 作为缓存键：播放器反复调用时命中缓存，零联网、瞬间返回。
function gaPlaybackWithInline(rawUrl, line) {
  var playUrl = gaNormalizePlayUrl(rawUrl);
  var cacheKey = gaStr(rawUrl);
  var inline = '';
  try {
    // 内存命中则直接用，零开销（打断播放器反复重试循环）
    if (cacheKey && GA_PLAYLIST_CACHE[cacheKey]) {
      inline = GA_PLAYLIST_CACHE[cacheKey];
    } else {
      // 新上下文内存为空，尝试从 storage 恢复
      gaPlaylistCacheLoad();
      if (cacheKey && GA_PLAYLIST_CACHE[cacheKey]) {
        inline = GA_PLAYLIST_CACHE[cacheKey];
      } else {
        var text = gaFetchPlaylistText(rawUrl);
        if (text) {
          inline = gaRewritePlaylist(text, playUrl);
          if (inline && cacheKey) gaPlaylistCacheSave(cacheKey, inline);
        }
      }
    }
  } catch (error) { inline = ''; }
  return gaPlayback(rawUrl, line, inline);
}

// ==================== 搜索 ====================

function gaEmptySearch(keyword, page) {
  return {
    pageType: 'search',
    id: 'getav-search',
    title: '搜索 ' + GETAV_TITLE,
    keyword: keyword,
    style: 'media.posterGrid',
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill',
    items: [],
    page: page,
    hasMore: false
  };
}

function gaSearchPage(keyword, page) {
  var query = gaStr(keyword).trim();
  var pageNo = Math.max(1, gaInt(page, 1));
  if (!query) return gaEmptySearch(query, pageNo);
  var res = gaSearchApi(query, pageNo);
  var items = [];
  for (var i = 0; i < res.movies.length; i += 1) {
    if (res.movies[i] && typeof res.movies[i] === 'object') items.push(gaVodItem(res.movies[i]));
  }
  return {
    pageType: 'search',
    id: 'getav-search:' + query,
    title: '搜索：' + query,
    keyword: query,
    style: 'media.posterGrid',
    itemAspectRatio: '2:3',
    imageOrientation: 'portrait',
    imageFit: 'fill',
    items: items,
    page: pageNo,
    hasMore: pageNo < res.totalPages
  };
}

function search(ctx) {
  var args = gaArgs(ctx);
  gaApplyOverride(args);
  var keyword = gaStr(gaPick(args.query, args.keyword, args.text, args.wd)).trim();
  try {
    return gaSearchPage(keyword, args.page);
  } catch (error) {
    var empty = gaEmptySearch(keyword, gaInt(args.page, 1));
    empty.items = [gaErrorItem((error && error.message) || error)];
    return empty;
  }
}

// ==================== 资源匹配 ====================

// ==================== 分类列表 ====================

// ==================== 别名 ====================

// ==================== 导出 ====================

var GetAVLibrary = {
  metadata: GetAVMetadata,
  getManifest: getManifest,
  getHome: getHome,
  getHomeSection: getHomeSection,
  getCategory: getCategory,
  getDetail: getDetail,
  getResourceVersions: getResourceVersions,
  resolvePlayback: resolvePlayback,
  search: search,
};

var __jsEvalReturn = GetAVLibrary;

if (typeof module !== 'undefined' && module && module.exports) {
  module.exports = GetAVLibrary;
}

if (typeof globalThis !== 'undefined') {
  globalThis.GetAVLibrary = GetAVLibrary;
  globalThis.WidgetMetadata = GetAVMetadata;
  globalThis.getManifest = getManifest;
  globalThis.getHome = getHome;
  globalThis.getHomeSection = getHomeSection;
  globalThis.getCategory = getCategory;
  globalThis.getDetail = getDetail;
  globalThis.getResourceVersions = getResourceVersions;
  globalThis.resolvePlayback = resolvePlayback;
  globalThis.search = search;
}
