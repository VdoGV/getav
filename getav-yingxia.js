// @name GetAV · 映匣源
// @description GetAV（getav.co / getav.net）TVBox JS 猫源，适配映匣 Yingxia / TVBox 系播放器。
// 用法：映匣 → 设置 → 添加订阅 → 从文件添加 getav-yingxia.js，或配合 tvbox.json 导入。
// 数据源：getav.co 公开 JSON 接口；播放为 HLS（index.txt 实为标准 m3u8，本源统一改写为 index.m3u8）。
//
// 映匣 iPhone/tv 用 QuickJS：仅用 req()/JSON/标准 JS，不依赖 require/process/Intl。

const HOST_DEFAULT = 'https://getav.co';
const STATIC = 'https://static.worldstatic.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOCALE = 'zh';

const API_HEADERS = {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': HOST_DEFAULT + '/zh'
};
const PLAY_HEADERS = { 'User-Agent': UA, 'Referer': HOST_DEFAULT + '/zh' };

function j(v) { return JSON.stringify(v); }
function str(v) { return v == null ? '' : String(v); }
function int(v, d) { const n = parseInt(v, 10); return isNaN(n) ? d : n; }
function pick() {
    for (let i = 0; i < arguments.length; i++) {
        const v = arguments[i];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
}
function isArr(a) { return Object.prototype.toString.call(a) === '[object Array]'; }
function clean(s) {
    return str(s)
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ').trim();
}
function clip(s, n) { s = str(s); return s.length > n ? s.slice(0, n) : s; }
function enc(s) { return encodeURIComponent(str(s)); }
function query(params) {
    const parts = [];
    for (const k in params) {
        if (params[k] === '' || params[k] === undefined || params[k] === null) continue;
        parts.push(k + '=' + encodeURIComponent(params[k]));
    }
    return parts.join('&');
}

function durationText(sec) {
    sec = int(sec, 0);
    if (!sec) return '';
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
    return h > 0 ? (h + '小时' + m + '分') : (m + '分钟');
}

// ---------- 网络 ----------
function httpGet(url, headers) {
    const r = req(url, { headers: headers || API_HEADERS });
    if (!r) return '';
    if (typeof r === 'string') return r;
    if (typeof r.content === 'string') return r.content;
    return '';
}

function isChallenge(text) {
    const h = str(text).slice(0, 3000);
    if (!h) return true;
    return /<html/i.test(h) &&
        /(Just a moment|cf-challenge|challenge-platform|Attention Required|cf-browser-verification|Enable JavaScript and cookies)/i.test(h);
}

function parseJson(text) {
    let t = str(text).replace(/^\uFEFF/, '').trim();
    if (!t) return null;
    const candidates = [t];
    const md = t.indexOf('Markdown Content:');
    if (md >= 0) candidates.unshift(t.slice(md + 16).trim());
    const brace = t.indexOf('{');
    if (brace > 0) candidates.unshift(t.slice(brace));
    for (const c of candidates) {
        try { return JSON.parse(c); } catch (e) { }
        const last = c.lastIndexOf('}');
        if (last > 0) { try { return JSON.parse(c.slice(0, last + 1)); } catch (e) { } }
    }
    return null;
}

function apiGet(path) {
    const url = HOST_DEFAULT + path;
    let text = httpGet(url, API_HEADERS);
    if (isChallenge(text)) {
        const relays = [
            'https://r.jina.ai/' + url,
            'https://api.allorigins.win/raw?url=' + enc(url),
            'https://api.codetabs.com/v1/proxy?quest=' + enc(url)
        ];
        for (const relay of relays) {
            text = httpGet(relay, { 'User-Agent': UA });
            if (text && !isChallenge(text)) break;
            text = '';
        }
    }
    const data = parseJson(text);
    if (!data || typeof data !== 'object') throw new Error('GetAV 接口返回异常');
    if (data.success === false) throw new Error(str(data.message || '接口失败'));
    return data;
}

// ---------- 条目映射 ----------
function cover(raw) {
    if (!raw) return '';
    if (raw.img && /^https?:\/\//i.test(str(raw.img))) return str(raw.img);
    const local = pick(raw.localImg, raw.localImgUrl, raw.cover);
    if (local) return STATIC + (str(local).charAt(0) === '/' ? local : '/' + local);
    if (raw.img) return STATIC + (str(raw.img).charAt(0) === '/' ? raw.img : '/' + raw.img);
    return '';
}

function vodItem(raw) {
    if (!raw) return null;
    const id = str(raw.id).trim();
    const title = clean(raw.title) || ('GetAV ' + id);
    const bits = [];
    const date = str(raw.date).slice(0, 10);
    if (date) bits.push(date);
    const dur = durationText(pick(raw.videoLength, raw.durationSeconds));
    if (dur) bits.push(dur);
    if (raw.is4k) bits.push('4K');
    return {
        vod_id: id,
        vod_name: title,
        vod_pic: cover(raw),
        vod_remarks: bits.join(' '),
        vod_year: date.slice(0, 4)
    };
}

function names(list) {
    const out = [];
    if (!isArr(list)) return out;
    for (const x of list) {
        const nm = clean(x && typeof x === 'object' ? pick(x.name, x.originalName) : x);
        if (nm && out.indexOf(nm) < 0) out.push(nm);
    }
    return out;
}

// ---------- 片源 ----------
function sourceKind(type) {
    const t = str(type).toLowerCase();
    const mp = /_part(\d+)$/i.exec(t);
    const part = mp ? int(mp[1], 1) : 1;
    const base = t.replace(/_part\d+$/i, '');
    const mq = /_(4k|\d{3,4}p)$/i.exec(base);
    const quality = mq ? mq[1].toLowerCase() : '';
    const kind = mq ? base.slice(0, base.length - mq[0].length) : base;
    return { kind: kind || 'raw', quality: quality, part: part };
}
function kindLabel(k) {
    if (k === 'raw') return '原版';
    if (k === 'cn') return '中文字幕';
    if (k.indexOf('uc') === 0) return '无码';
    if (k === '4k') return '4K';
    return k ? k.toUpperCase() : '线路';
}
function kindRank(k) {
    if (k === 'raw') return 0;
    if (k.indexOf('uc') === 0) return 1;
    if (k === 'cn') return 2;
    return 3;
}
// 站点下发的索引是 index.txt，正文实为标准 HLS；改写为 .m3u8 便于播放器识别。
function normalizePlayUrl(url) {
    return str(url).trim().replace(/(\/index)\.txt(?=\?|$)/i, '$1.m3u8');
}
function videoLines(raw) {
    const out = [];
    const list = raw && raw.videoSources;
    if (isArr(list)) {
        for (const s of list) {
            if (!s || typeof s !== 'object') continue;
            const url = normalizePlayUrl(str(s.url).trim());
            if (!url) continue;
            const p = sourceKind(s.type);
            const name = kindLabel(p.kind) +
                (p.quality ? ' · ' + p.quality.toUpperCase() : '') +
                (p.part > 1 ? ' · 第' + p.part + '段' : '');
            out.push({ name: name, url: url, rank: kindRank(p.kind), part: p.part });
        }
    }
    const fb = [
        ['localM3u8Path', '原版'], ['localM3u8PathCn', '中文字幕'],
        ['localM3u8PathUc', '无码'], ['localM3u8Path4k', '4K']
    ];
    for (let f = 0; f < fb.length; f++) {
        const u = normalizePlayUrl(str(raw && raw[fb[f][0]]).trim());
        if (!u) continue;
        let dup = false;
        for (const line of out) { if (line.url === u) { dup = true; break; } }
        if (dup) continue;
        out.push({ name: fb[f][1], url: u, rank: 100 + f, part: 1 });
    }
    out.sort((a, b) => (a.part - b.part) || (a.rank - b.rank));
    return out;
}

function listMovies(params, page) {
    params = params || {};
    params.page = Math.max(1, int(page, 1));
    params.limit = Math.min(60, Math.max(1, int(params.limit, 24)));
    const data = apiGet('/api/movies?' + query(params));
    const d = data.data || {};
    const movies = isArr(d.movies) ? d.movies : [];
    const list = [];
    for (const m of movies) { const v = vodItem(m); if (v) list.push(v); }
    return {
        page: int(d.page, params.page),
        pagecount: int(d.totalPages, 1),
        limit: params.limit,
        total: int(d.total, list.length),
        list: list
    };
}

// ---------- TVBox 接口 ----------
async function init(ext) { }

async function home(filter) {
    const cls = [
        { type_id: 'hot', type_name: '热门' },
        { type_id: 'latest', type_name: '最新' },
        { type_id: 'new', type_name: '新片' },
        { type_id: 'censored', type_name: '有码' },
        { type_id: 'uncensored', type_name: '无码' },
        { type_id: 'subtitle', type_name: '中文字幕' },
        { type_id: '4k', type_name: '4K' }
    ];
    try {
        const g = apiGet('/api/genres?limit=16&sort=popular&locale=' + LOCALE);
        const gs = ((g.data || {}).genres) || [];
        for (let i = 0; i < gs.length && i < 16; i++) {
            const nm = pick(gs[i].name, gs[i].originalName);
            if (nm) cls.push({ type_id: 'genre_' + gs[i].id, type_name: '题材·' + nm });
        }
    } catch (e) { }
    try {
        const s = apiGet('/api/stars?page=1&limit=12&sort=popular');
        const ss = ((s.data || {}).stars) || [];
        for (let i = 0; i < ss.length && i < 12; i++) {
            const sn = pick(ss[i].name, ss[i].originalName);
            if (sn) cls.push({ type_id: 'star_' + sn, type_name: '演员·' + sn });
        }
    } catch (e) { }
    return j({ class: cls, filters: {} });
}

async function homeVod() {
    try { return j(listMovies({ category: 'hot', sortBy: 'daily' }, 1)); }
    catch (e) { return j({ list: [] }); }
}

async function category(tid, pg, filter, extend) {
    try {
        const key = str(tid);
        const params = {};
        let m;
        if ((m = /^genre_(.+)$/.exec(key))) params.genre = m[1];
        else if ((m = /^star_(.+)$/.exec(key))) params.star = m[1];
        else if (key === 'hot') { params.category = 'hot'; params.sortBy = 'daily'; }
        else if (key === 'new') { params.category = 'new-releases'; params.sortBy = 'releaseDate'; }
        else if (key === 'censored') params.category = 'censored';
        else if (key === 'uncensored') params.category = 'uncensored';
        else if (key === 'subtitle') params.category = 'subtitle';
        else if (key === '4k') params.category = '4k';
        else params.sortBy = 'uploadDate';
        return j(listMovies(params, pg));
    } catch (e) {
        return j({ page: int(pg, 1), pagecount: 0, limit: 0, total: 0, list: [] });
    }
}

async function detail(id) {
    try {
        const data = apiGet('/api/movies/' + enc(id));
        const raw = data.data || data;
        if (!raw || !raw.id) return j({ list: [] });
        const lines = videoLines(raw);
        const froms = [], urls = [];
        for (const line of lines) {
            froms.push(line.name);
            urls.push('正片$' + line.url);
        }
        const desc = clip(clean(pick(raw.description, raw.plot, raw.title)), 500);
        const stars = names(raw.stars), genres = names(raw.genres);
        let content = desc;
        if (stars.length) content += '\n演员：' + stars.join('、');
        if (genres.length) content += '\n题材：' + genres.join('、');
        return j({
            list: [{
                vod_id: str(raw.id),
                vod_name: clean(raw.title),
                vod_pic: cover(raw),
                vod_remarks: durationText(pick(raw.videoLength, raw.durationSeconds)),
                vod_year: str(raw.date).slice(0, 4),
                vod_content: content,
                vod_play_from: froms.join('$$$'),
                vod_play_url: urls.join('$$$')
            }]
        });
    } catch (e) {
        return j({ list: [] });
    }
}

async function search(wd, quick, pg) {
    try {
        const data = apiGet('/api/search?' + query({ q: str(wd), locale: LOCALE, page: Math.max(1, int(pg, 1)) }));
        const d = data.data || {};
        const movies = isArr(d.movies) ? d.movies : [];
        const list = [];
        for (const m of movies) { const v = vodItem(m); if (v) list.push(v); }
        return j({
            page: int(d.page, int(pg, 1)),
            pagecount: int(d.totalPages, 1),
            limit: list.length,
            total: int(d.total, list.length),
            list: list
        });
    } catch (e) {
        return j({ list: [] });
    }
}

async function play(flag, id, flags) {
    return j({ parse: 0, url: normalizePlayUrl(id), header: PLAY_HEADERS });
}

export default { init, home, homeVod, category, detail, search, play };
