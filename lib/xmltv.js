'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CHANNELS = {
  kan: {
    id: 'Kan 11',
    name: 'Kan 11',
    yesId: 'CH30',
    freetvId: '3370462',
    epgshareId: 'כאן.11.il',
    logo: 'https://images.frp1.ott.kaltura.com/Service.svc/GetImage/p/3197/entry_id/3ee36e3305694613b4b82aa97703ac2a/version/4',
  },
  mako: {
    id: 'Keshet 12',
    name: 'Keshet 12',
    yesId: 'CH34',
    freetvId: '3340020',
    epgshareId: 'קשת.il',
    logo: 'https://images.frp1.ott.kaltura.com/Service.svc/GetImage/p/3197/entry_id/a3ff442c67a84f8c904cd4636eecbdd8/version/4',
  },
  reshet: {
    id: 'Reshet 13',
    name: 'Reshet 13',
    yesId: 'CH36',
    freetvId: '3328044',
    epgshareId: 'רשת.il',
    logo: 'https://images.frp1.ott.kaltura.com/Service.svc/GetImage/p/3197/entry_id/7ed219e2533e4e719fff2385ea24d6ae/version/8',
  },
};

const YES_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Linux; Linux x86_64) AppleWebKit/600.3 (KHTML, like Gecko) Chrome/48.0.2544.291 Safari/600',
  Accept: 'application/json',
};

const EPGSHARE_URL = 'https://epgshare01.online/epgshare01/epg_ripper_IL1.xml.gz';

const NEWS_KEYWORDS = [
  'חדשות',
  'מבזק',
  'מהדורה',
  'מהדורת',
  'אקטואליה',
  'שש עם',
  'חמש עם',
  'שבע עם',
  'פגוש את העיתונות',
  'אולפן שישי',
  'תוכנית חיסכון',
  'דוח מצב',
  'עובדה',
  'זמן אמת',
  'הצינור',
  'אזור בחירה',
  'הבוקר',
  'גליק ותמר',
  'אברי ושרקי',
  'מהצד השני',
  'העולם היום',
  'משחקי הכיס',
  'משדר מיוחד',
  'בוקר טוב',
  'ערב ערב',
];

const SPORTS_KEYWORDS = [
  'כדורגל',
  'כדורסל',
  'ליגת האלופות',
  'מונדיאל',
  'אולימפיאד',
  'חדשות הספורט',
  'טניס',
  'ספורט',
];

const KIDS_KEYWORDS = ['כאן חינוכית', 'פרפר נחמד', 'רחוב סומסום', 'לילדים'];

const DOC_KEYWORDS = ['סרט תיעודי', 'תיעודי', 'דוקו'];

let epgshareCachePromise = null;

function decodeHtml(str) {
  if (!str) return '';
  const named = {
    '&quot;': '"',
    '&apos;': "'",
    '&#x27;': "'",
    '&#39;': "'",
    '&lt;': '<',
    '&gt;': '>',
    '&nbsp;': ' ',
    '&amp;': '&',
  };
  return String(str).replace(
    /&(?:quot|apos|lt|gt|nbsp|amp);|&#x([0-9a-fA-F]+);|&#(\d+);/g,
    (m, hex, dec) => {
      if (hex) return String.fromCodePoint(parseInt(hex, 16));
      if (dec) return String.fromCodePoint(parseInt(dec, 10));
      return named[m.toLowerCase()] || m;
    }
  );
}

function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[<>&'"]/g, (ch) => {
    switch (ch) {
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '&':
        return '&amp;';
      case "'":
        return '&apos;';
      case '"':
        return '&quot;';
      default:
        return ch;
    }
  });
}

function toEpochMs(input) {
  if (typeof input === 'number') return input;
  const ms = Date.parse(String(input));
  return Number.isFinite(ms) ? ms : NaN;
}

function formatXmltvUtc(msOrIso) {
  const ms = toEpochMs(msOrIso);
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())} +0000`
  );
}

function isoDateUtc(msOrIso) {
  const ms = toEpochMs(msOrIso);
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function polishDescription(rawDesc) {
  if (!rawDesc) return { desc: '', isRerun: false, isLive: false };
  let text = decodeHtml(String(rawDesc))
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return { desc: '', isRerun: false, isLive: false };

  const isRerun = /(?:^|[\s.(])ש\.ח\.?(?:$|[\s.)])|שידור\s+חוזר/u.test(text);
  const isLive = /שידור\s+חי/u.test(text);

  // Iteratively strip trailing Israeli broadcast technical codes (captions/signing/reruns).
  const trailingPatterns = [
    /\s*\(n\)\s*$/iu,
    /\s*\(ש\.?ח\.?\)\s*$/u,
    /(?:^|[\s.,/])ש\.ח\.?\s*$/u,
    /(?:^|[\s.,/])ת\.פ\.?\s*$/u,
    /(?:^|[\s.,/])שידור\s+חי\.?\s*$/u,
    /(?:^|[\s.,/])כ['׳]\s*(?:עב|סמ)['׳]?(?:\s*[/]\s*(?:עב|סמ|שס["״]י)['׳]?)?\.?\s*$/u,
    /(?:^|[\s.,/])שס["״]י\.?\s*$/u,
  ];

  let prev;
  do {
    prev = text;
    // Strip trailing separators except preserve a sentence-ending period when safe.
    for (const pat of trailingPatterns) {
      const m = text.match(pat);
      if (m) {
        const hadPeriodBefore = text.slice(0, m.index).endsWith('.');
        const startsWithPeriod = m[0].startsWith('.');
        text = text.slice(0, m.index).trimEnd();
        if ((hadPeriodBefore || startsWithPeriod) && text && !text.endsWith('.')) {
          text += '.';
        }
      }
    }
    text = text.replace(/\s*[,/]+\s*$/, '').trim();
  } while (text !== prev);

  text = text.replace(/\.{2,}$/, '.').trim();
  return { desc: text, isRerun, isLive };
}

function classifyCategory(rawTitle, desc = '', overrides = {}) {
  const combined = `${rawTitle || ''} ${desc || ''}`;
  for (const [key, cat] of Object.entries(overrides || {})) {
    if ((rawTitle || '').includes(key)) return cat;
  }

  const isEpisodic = /פרק|עונה|סדר[הת]/u.test(combined);
  const titleMovie = /^(?:סרט\b|הסרט\b)/u.test((rawTitle || '').trim());
  const filmPhrase = /סרט\s+(?:קולנוע|עלילתי|דרמה|קומדיה|אקשן|מתח)/u.test(combined);

  if (DOC_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'Documentary';
  }
  if ((titleMovie || filmPhrase) && !isEpisodic) {
    return 'Movie';
  }
  if (SPORTS_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'Sports';
  }
  if (KIDS_KEYWORDS.some((kw) => combined.includes(kw))) {
    return 'Kids';
  }
  if (NEWS_KEYWORDS.some((kw) => (rawTitle || '').includes(kw))) {
    return 'News';
  }
  return 'Series';
}

function parseShowMetadata(rawTitle, category) {
  let title = decodeHtml(rawTitle || '').replace(/\s+/g, ' ').replace(/\s*[-–]+\s*$/, '').trim();
  let titleIsRerun = false;
  let titleIsLive = false;

  const livePrefix = /^(?:ישיר!?\s+|שידור\s+חי\s*[-–:]\s*)/u;
  if (livePrefix.test(title)) {
    titleIsLive = true;
    title = title.replace(livePrefix, '').trim();
  }

  const rerunPrefix = /^ש\.ח\.?\s*[-–:]\s*/u;
  if (rerunPrefix.test(title)) {
    titleIsRerun = true;
    title = title.replace(rerunPrefix, '').trim();
  }

  const rerunSuffix = /\s*\(ש\.?ח\.?\)\s*$/u;
  if (rerunSuffix.test(title)) {
    titleIsRerun = true;
    title = title.replace(rerunSuffix, '').trim();
  }

  let showTitle = title || 'Unknown';
  let episodeName = '';
  let seasonNum = '';
  let episodeNum = '';

  const splitMatch = title.match(/\s+[-–]\s+|:\s+/);
  if (splitMatch && splitMatch.index > 0) {
    showTitle = title.slice(0, splitMatch.index).trim();
    episodeName = title.slice(splitMatch.index + splitMatch[0].length).trim();
  }

  if (category !== 'Movie') {
    const sMatch = title.match(/עונה\s*(\d+)/u);
    if (sMatch) seasonNum = sMatch[1];

    const eMatch = title.match(/פרק\s*(\d+)/u);
    if (eMatch) {
      episodeNum = eMatch[1];
    } else if (episodeName) {
      const subNum = episodeName.match(/^(\d+)(?:\.\s*(.+)|\.?\s*)$/);
      if (subNum) {
        episodeNum = subNum[1];
        episodeName = subNum[2] ? subNum[2].trim() : '';
      }
    }

    const trailingSeason = showTitle.match(/^(.+?)\s+(\d+)$/);
    if (trailingSeason) {
      const num = parseInt(trailingSeason[2], 10);
      const isChannelNumber = /(?:חדשות|כאן|קשת|רשת|ערוץ)\s+\d+$/u.test(showTitle);
      if (num >= 1 && num <= 25 && !isChannelNumber) {
        showTitle = trailingSeason[1].trim();
        if (!seasonNum) seasonNum = String(num);
      }
    }

    if (episodeNum && !seasonNum) {
      seasonNum = '1';
    }
  }

  return {
    showTitle: (showTitle || title || 'Unknown').replace(/\s*[-–]+\s*$/, '').trim() || 'Unknown',
    episodeName,
    seasonNum,
    episodeNum,
    titleIsRerun,
    titleIsLive,
  };
}

async function fetchWithRetry(url, options = {}, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(options.timeoutMs || 15000),
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} for ${url}`);
        err.status = res.status;
        if (res.status >= 500 && attempt < retries) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        throw err;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastErr;
}

const MAX_GAP_CLOSE_MS = 45 * 60000;

function normalizeAndSortItems(rawItems) {
  const valid = rawItems
    .filter((it) => Number.isFinite(it.startMs) && Number.isFinite(it.endMs) && it.endMs > it.startMs)
    .sort((a, b) => a.startMs - b.startMs);

  const deduped = [];
  const seenStart = new Set();
  for (const item of valid) {
    if (seenStart.has(item.startMs)) continue;
    seenStart.add(item.startMs);
    if (deduped.length > 0) {
      const prev = deduped[deduped.length - 1];
      if (prev.endMs > item.startMs) {
        prev.endMs = item.startMs;
      } else if (item.startMs - prev.endMs > 0 && item.startMs - prev.endMs <= MAX_GAP_CLOSE_MS) {
        prev.endMs = item.startMs;
      }
    }
    deduped.push({ ...item });
  }
  return deduped.filter((it) => it.endMs > it.startMs);
}

function formatPosterUrl(url) {
  if (typeof url === 'string' && url.startsWith('https://fykswkmjb.filerobot.com/')) {
    const base = url.split('?')[0];
    return `${base}?w=600&h=900&func=crop&gravity=auto&force_format=jpeg`;
  }
  return url || '';
}

function israelOffsetForDate(dateObj) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      timeZoneName: 'shortOffset',
    }).formatToParts(dateObj);
    const tzName = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT+2';
    const m = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (m) {
      const sign = m[1];
      const hh = String(m[2]).padStart(2, '0');
      const mm = String(m[3] || '0').padStart(2, '0');
      return `${sign}${hh}${mm}`;
    }
  } catch {
    // Fallback to standard Israel time.
  }
  return '+0200';
}

function israelDateIso(dateObj) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dateObj);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  const d = parts.find((p) => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

async function fetchFreetvSchedule(liveId, days = 7) {
  if (!liveId) return [];
  const all = [];
  const baseDate = new Date();
  const requests = [];
  let pagesOk = 0;
  let firstErr = '';

  for (let offset = 0; offset < days; offset++) {
    const d0 = new Date(baseDate.getTime() + offset * 86400000);
    const d1 = new Date(baseDate.getTime() + (offset + 1) * 86400000);
    const since = `${israelDateIso(d0)}T00:00${israelOffsetForDate(d0)}`;
    const till = `${israelDateIso(d1)}T00:00${israelOffsetForDate(d1)}`;
    const url =
      `https://web.freetv.tv/api/products/lives/programmes?liveId[]=${encodeURIComponent(liveId)}` +
      `&since=${encodeURIComponent(since)}&till=${encodeURIComponent(till)}&lang=HEB&platform=BROWSER`;
    requests.push(
      fetchWithRetry(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      })
        .then((r) => r.json())
        .then((json) => {
          pagesOk++;
          return Array.isArray(json) ? json : [];
        })
        .catch((err) => {
          if (!firstErr) firstErr = `${israelDateIso(d0)}: ${err.message}`;
          return [];
        })
    );
  }

  const pages = await Promise.all(requests);
  for (const items of pages) {
    for (const item of items) {
      const startMs = toEpochMs(item.since);
      const endMs = toEpochMs(item.till);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      // Intentionally omit external image URLs from this source (geo-restricted/stretched).
      all.push({
        startMs,
        endMs,
        rawTitle: item.title || 'Unknown',
        rawDesc: item.description || item.lead || '',
        iconUrl: '',
        airDate: isoDateUtc(startMs),
        isRerun: Boolean(item.repeat),
        isLive: Boolean(item.liveBroadcast),
      });
    }
  }

  const normalized = normalizeAndSortItems(all);
  console.log(
    `[freetv:${liveId}] fetched ${pagesOk}/${requests.length} days, ${normalized.length} programmes` +
      (pagesOk === 0 && firstErr ? ` (${firstErr})` : '')
  );
  return normalized;
}

async function fetchYesSchedule(siteId, days = 7) {
  const all = [];
  const now = new Date();
  const requests = [];
  let pagesOk = 0;
  let firstErr = '';

  for (let offset = -1; offset < days; offset++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
    const dateParam = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
    const url = `https://svc.yes.co.il/api/content/broadcast-schedule/channels/${siteId}?date=${dateParam}&ignorePastItems=false`;
    requests.push(
      fetchWithRetry(url, { headers: YES_HEADERS })
        .then((r) => r.json())
        .then((json) => {
          pagesOk++;
          return Array.isArray(json?.items) ? json.items : [];
        })
        .catch((err) => {
          if (!firstErr) firstErr = `${dateParam}: ${err.message}`;
          return [];
        })
    );
  }

  const pages = await Promise.all(requests);
  for (const items of pages) {
    for (const item of items) {
      const startMs = toEpochMs(item.starts);
      const endMs = toEpochMs(item.ends);
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      const rawImg =
        typeof item.imageUrl === 'string' && item.imageUrl.startsWith('https://')
          ? item.imageUrl.trim()
          : '';
      const img = formatPosterUrl(rawImg);
      all.push({
        startMs,
        endMs,
        rawTitle: item.title || 'Unknown',
        rawDesc: item.description || '',
        iconUrl: img,
        airDate: isoDateUtc(startMs),
        isRerun: false,
        isLive: false,
      });
    }
  }

  const normalized = normalizeAndSortItems(all);
  console.log(
    `[yes:${siteId}] fetched ${pagesOk}/${requests.length} days, ${normalized.length} programmes` +
      (pagesOk === 0 && firstErr ? ` (${firstErr})` : '')
  );
  return normalized;
}

function mergeWithNowBridge(primaryItems, fallbackItems, nowMs = Date.now()) {
  if (!primaryItems || primaryItems.length === 0) {
    return normalizeAndSortItems(fallbackItems || []);
  }
  const pri = normalizeAndSortItems(primaryItems);
  if (!fallbackItems || fallbackItems.length === 0) {
    return pri;
  }
  const fb = normalizeAndSortItems(fallbackItems);
  const firstStart = pri[0].startMs;
  const lastEnd = pri[pri.length - 1].endMs;
  const titleIcons = new Map();
  for (const item of pri) {
    if (item.iconUrl && !item.iconUrl.includes('images.frp1.ott.kaltura.com')) {
      const key = normalizeTitleForMatch(item.rawTitle);
      if (key && !titleIcons.has(key)) titleIcons.set(key, item.iconUrl);
    }
  }
  const resolveBridgedIcon = (item) => {
    const cur = item.iconUrl || '';
    if (cur && !cur.includes('images.frp1.ott.kaltura.com')) return cur;
    return titleIcons.get(normalizeTitleForMatch(item.rawTitle)) || cur;
  };
  const bridged = [];

  // Near Israel midnight, upstream omits already-started programmes: bridge the active 'now' slot and clamp at pri[0].startMs.
  if (firstStart > nowMs) {
    for (const item of fb) {
      if (item.endMs > nowMs && item.startMs < firstStart) {
        const endMs = Math.min(item.endMs, firstStart);
        if (endMs > item.startMs) {
          bridged.push({ ...item, endMs, iconUrl: resolveBridgedIcon(item) });
        }
      }
    }
  }

  bridged.push(...pri);

  if (lastEnd - nowMs < 12 * 3600000) {
    for (const item of fb) {
      if (item.startMs >= lastEnd) {
        bridged.push({ ...item, iconUrl: resolveBridgedIcon(item) });
      }
    }
  }

  return normalizeAndSortItems(bridged);
}

function parseXmltvTimestamp(str) {
  const m = String(str || '')
    .trim()
    .match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-]\d{2})(\d{2}))?$/);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s, tzh, tzm] = m;
  let ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  if (tzh) {
    const sign = tzh.startsWith('-') ? -1 : 1;
    const offsetMin = Math.abs(parseInt(tzh, 10)) * 60 + parseInt(tzm, 10);
    ms -= sign * offsetMin * 60000;
  }
  return ms;
}

async function getEpgshareXmlText() {
  if (!epgshareCachePromise) {
    epgshareCachePromise = (async () => {
      const res = await fetchWithRetry(EPGSHARE_URL, {
        headers: { 'User-Agent': 'tv-guide-epg/2.0' },
        timeoutMs: 25000,
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const raw = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf;
      return raw.toString('utf-8');
    })().catch((err) => {
      epgshareCachePromise = null;
      throw err;
    });
  }
  return epgshareCachePromise;
}

async function fetchEpgshareChannel(epgshareId) {
  const xmlText = await getEpgshareXmlText();
  const items = [];
  const progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  let m;
  while ((m = progRe.exec(xmlText)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const chMatch = attrs.match(/channel="([^"]+)"/);
    if (!chMatch || decodeHtml(chMatch[1]) !== epgshareId) continue;

    const stMatch = attrs.match(/start="([^"]+)"/);
    const spMatch = attrs.match(/stop="([^"]+)"/);
    if (!stMatch || !spMatch) continue;

    const startMs = parseXmltvTimestamp(stMatch[1]);
    const endMs = parseXmltvTimestamp(spMatch[1]);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;

    const titleM = body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/);
    const subM = body.match(/<sub-title\b[^>]*>([\s\S]*?)<\/sub-title>/);
    const descM = body.match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/);

    const rawTitle = titleM ? decodeHtml(titleM[1]).trim() : '';
    if (!rawTitle) continue;
    const sub = subM ? decodeHtml(subM[1]).trim() : '';
    const fullTitle = sub ? `${rawTitle} - ${sub}` : rawTitle;
    const rawDesc = descM ? decodeHtml(descM[1]).trim() : '';

    // Intentionally skip Kaltura programme thumbnails from this source (commonly 404).
    items.push({
      startMs,
      endMs,
      rawTitle: fullTitle,
      rawDesc,
      iconUrl: '',
      airDate: isoDateUtc(startMs),
      isRerun: false,
      isLive: false,
    });
  }
  return normalizeAndSortItems(items);
}

function buildProgrammes(rawItems, channelMeta, overrides = {}) {
  const normalized = normalizeAndSortItems(rawItems);
  const titleIcons = new Map();
  for (const it of normalized) {
    if (it.iconUrl && !it.iconUrl.includes('images.frp1.ott.kaltura.com')) {
      const formatted = formatPosterUrl(it.iconUrl);
      const key = normalizeTitleForMatch(it.rawTitle);
      if (formatted && key && !titleIcons.has(key)) {
        titleIcons.set(key, formatted);
      }
    }
  }
  return normalized.map((item) => {
    const { desc, isRerun: descRerun, isLive: descLive } = polishDescription(item.rawDesc);
    const category = classifyCategory(item.rawTitle, desc, overrides);
    const meta = parseShowMetadata(item.rawTitle, category);
    const isRerun = Boolean(item.isRerun || descRerun || meta.titleIsRerun);
    const ownIcon =
      item.iconUrl && !item.iconUrl.includes('images.frp1.ott.kaltura.com')
        ? formatPosterUrl(item.iconUrl)
        : '';
    const inheritedIcon = ownIcon || titleIcons.get(normalizeTitleForMatch(item.rawTitle)) || '';
    const iconUrl = inheritedIcon || channelMeta.logo || '';
    const categories = [category];
    if (category === 'Documentary' && meta.episodeNum) {
      categories.push('Series');
    }

    return {
      startMs: item.startMs,
      endMs: item.endMs,
      startXml: formatXmltvUtc(item.startMs),
      stopXml: formatXmltvUtc(item.endMs),
      channelId: channelMeta.id,
      title: meta.showTitle,
      subTitle: meta.episodeName,
      desc,
      categories,
      seasonNum: meta.seasonNum,
      episodeNum: meta.episodeNum,
      airDate: item.airDate || isoDateUtc(item.startMs),
      isRerun,
      isLive: Boolean(item.isLive || descLive || meta.titleIsLive),
      iconUrl,
    };
  });
}

function renderChannelXml(channelMeta, programmes, generatorName = 'Israeli EPG Builder') {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<tv generator-info-name="${escapeXml(generatorName)}">`,
    `  <channel id="${escapeXml(channelMeta.id)}">`,
    `    <display-name lang="en">${escapeXml(channelMeta.name)}</display-name>`,
  ];
  if (channelMeta.logo) {
    lines.push(`    <icon src="${escapeXml(channelMeta.logo)}" />`);
  }
  lines.push('  </channel>');

  for (const p of programmes) {
    lines.push(
      `  <programme start="${escapeXml(p.startXml)}" stop="${escapeXml(p.stopXml)}" channel="${escapeXml(p.channelId)}">`
    );
    lines.push(`    <title lang="he">${escapeXml(p.title)}</title>`);
    if (p.subTitle) {
      lines.push(`    <sub-title lang="he">${escapeXml(p.subTitle)}</sub-title>`);
    }
    if (p.desc) {
      lines.push(`    <desc lang="he">${escapeXml(p.desc)}</desc>`);
    }
    for (const cat of p.categories) {
      lines.push(`    <category lang="en">${escapeXml(cat)}</category>`);
    }
    const primaryCat = p.categories[0];
    if (primaryCat !== 'Movie') {
      if (p.episodeNum) {
        lines.push(
          `    <episode-num system="onscreen">S${escapeXml(p.seasonNum)}E${escapeXml(p.episodeNum)}</episode-num>`
        );
      } else if (p.airDate) {
        lines.push(`    <episode-num system="original-air-date">${escapeXml(p.airDate)}</episode-num>`);
      }
    }
    lines.push('    <video>');
    lines.push('      <present>yes</present>');
    lines.push('      <colour>yes</colour>');
    lines.push('      <aspect>16:9</aspect>');
    lines.push('      <quality>HDTV</quality>');
    lines.push('    </video>');
    if (p.isRerun) {
      lines.push('    <previously-shown />');
    }
    if (p.iconUrl) {
      lines.push(`    <icon src="${escapeXml(p.iconUrl)}" />`);
    }
    lines.push('  </programme>');
  }

  lines.push('</tv>');
  return lines.join('\n') + '\n';
}

function inspectCoverage(items, nowMs = Date.now()) {
  if (!items || items.length === 0) {
    return { count: 0, hasNow: false, hoursAhead: 0 };
  }
  const hasNow = items.some((it) => it.startMs <= nowMs && nowMs < it.endMs);
  const maxEnd = Math.max(...items.map((it) => it.endMs));
  const hoursAhead = Math.max(0, (maxEnd - nowMs) / 3600000);
  return { count: items.length, hasNow, hoursAhead };
}

function existingFileStats(filePath, nowMs = Date.now()) {
  try {
    if (!fs.existsSync(filePath)) return { count: 0, hasNow: false };
    const xml = fs.readFileSync(filePath, 'utf-8');
    const matches = [...xml.matchAll(/<programme\b[^>]*start="([^"]+)"[^>]*stop="([^"]+)"/g)];
    let hasNow = false;
    for (const m of matches) {
      const s = parseXmltvTimestamp(m[1]);
      const e = parseXmltvTimestamp(m[2]);
      if (s <= nowMs && nowMs < e) {
        hasNow = true;
        break;
      }
    }
    return { count: matches.length, hasNow };
  } catch {
    return { count: 0, hasNow: false };
  }
}

function safeWriteChannelXml(outputFile, channelMeta, programmes, generatorName) {
  const dir = path.dirname(outputFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const nowMs = Date.now();
  const nextStats = inspectCoverage(programmes, nowMs);
  const prevStats = existingFileStats(outputFile, nowMs);

  if (nextStats.count === 0) {
    if (prevStats.count > 0) {
      console.warn(`[${channelMeta.name}] Guard triggered: 0 programmes fetched; keeping existing XML (${prevStats.count}).`);
      return { written: false, reason: 'empty-wipe-guard' };
    }
    throw new Error(`[${channelMeta.name}] 0 programmes fetched and no existing XML cache.`);
  }

  if (!nextStats.hasNow && prevStats.hasNow) {
    console.warn(`[${channelMeta.name}] Guard triggered: new data lacks current airing while existing XML has it; keeping existing XML.`);
    return { written: false, reason: 'now-coverage-guard' };
  }

  const xml = renderChannelXml(channelMeta, programmes, generatorName);
  const tmpFile = `${outputFile}.tmp`;
  fs.writeFileSync(tmpFile, xml, 'utf-8');
  fs.renameSync(tmpFile, outputFile);
  return {
    written: true,
    count: nextStats.count,
    hasNow: nextStats.hasNow,
    hoursAhead: Math.round(nextStats.hoursAhead * 10) / 10,
  };
}

function normalizeTitleForMatch(title) {
  const meta = parseShowMetadata(title, 'Series');
  return meta.showTitle
    .replace(/["'״׳.,!?()\-–:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = {
  CHANNELS,
  decodeHtml,
  escapeXml,
  formatXmltvUtc,
  isoDateUtc,
  polishDescription,
  classifyCategory,
  parseShowMetadata,
  fetchWithRetry,
  formatPosterUrl,
  mergeWithNowBridge,
  fetchYesSchedule,
  fetchFreetvSchedule,
  fetchEpgshareChannel,
  buildProgrammes,
  renderChannelXml,
  safeWriteChannelXml,
  inspectCoverage,
  normalizeTitleForMatch,
};
