'use strict';

const path = require('path');
const {
  CHANNELS,
  fetchWithRetry,
  fetchYesSchedule,
  fetchEpgshareChannel,
  mergeWithNowBridge,
  formatPosterUrl,
  buildProgrammes,
  safeWriteChannelXml,
  inspectCoverage,
  isoDateUtc,
  normalizeTitleForMatch,
} = require('../lib/xmltv');

const MAKO_API_URL = 'https://www.mako.co.il/AjaxPage?jspName=EPGResponse.jsp';
const OUTPUT_FILE = path.join(__dirname, '../xml/mako.xml');

const KESHET_OVERRIDES = {
  'המירוץ למיליון': 'Series',
  'ארץ נהדרת': 'Series',
  'מאסטר שף': 'Series',
  'הכוכב הבא': 'Series',
  'סברי מרנן': 'Series',
  'חתונה ממבט ראשון': 'Series',
  עובדה: 'News',
  'אברי ושרקי': 'News',
  'אופירה ולוינסון': 'News',
};

function parseMakoAirDate(item, startMs) {
  if (typeof item.StartTime === 'string') {
    const m = item.StartTime.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  }
  return isoDateUtc(startMs);
}

function isUsableUrl(url) {
  return typeof url === 'string' && url.startsWith('https://') && !/placeholder/i.test(url);
}

async function fetchMakoItems() {
  const res = await fetchWithRetry(MAKO_API_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json',
      Referer: 'https://www.mako.co.il/',
    },
  });
  const json = await res.json();
  const rawList = json?.programs;
  if (!Array.isArray(rawList)) {
    throw new Error('Invalid Mako EPG JSON format');
  }

  return rawList
    .map((item) => {
      const startMs = Number(item.StartTimeUTC);
      const durationMs = Number(item.DurationMs);
      const endMs = startMs + durationMs;
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;

      let iconUrl = '';
      if (isUsableUrl(item.Picture)) {
        iconUrl = item.Picture.trim();
      } else if (isUsableUrl(item.MobilePicture)) {
        iconUrl = item.MobilePicture.trim();
      } else if (isUsableUrl(item.newsLogo)) {
        iconUrl = item.newsLogo.trim();
      }

      return {
        startMs,
        endMs,
        rawTitle: item.ProgramName || 'Unknown',
        rawDesc: item.EventDescription || '',
        iconUrl,
        airDate: parseMakoAirDate(item, startMs),
        isRerun: Boolean(item.RerunBroadcast),
        isLive: Boolean(item.LiveBroadcast),
      };
    })
    .filter(Boolean);
}

function enrichIconsFromYes(items, yesItems) {
  if (!yesItems || yesItems.length === 0) return items;

  const yesEntries = [];
  const byTitle = new Map();
  for (const y of yesItems) {
    if (!y.iconUrl) continue;
    const posterUrl = formatPosterUrl(y.iconUrl);
    const titleKey = normalizeTitleForMatch(y.rawTitle);
    yesEntries.push({ startMs: y.startMs, titleKey, posterUrl });
    if (titleKey && !byTitle.has(titleKey)) {
      byTitle.set(titleKey, posterUrl);
    }
  }

  return items.map((it) => {
    const mTitle = normalizeTitleForMatch(it.rawTitle);
    const titleWithin20m = yesEntries.find(
      (y) => y.titleKey && y.titleKey === mTitle && Math.abs(y.startMs - it.startMs) <= 20 * 60000
    );
    if (titleWithin20m) return { ...it, iconUrl: titleWithin20m.posterUrl };

    const timeWithin5m = yesEntries.find((y) => Math.abs(y.startMs - it.startMs) <= 5 * 60000);
    if (timeWithin5m) return { ...it, iconUrl: timeWithin5m.posterUrl };

    const exactTitleIcon = mTitle ? byTitle.get(mTitle) : '';
    if (exactTitleIcon) return { ...it, iconUrl: exactTitleIcon };

    return it;
  });
}

async function buildGuide() {
  const ch = CHANNELS.mako;
  let rawItems = [];
  let source = 'mako';
  let yesItems = [];

  try {
    rawItems = await fetchMakoItems();
  } catch (err) {
    console.warn(`[Keshet 12] Mako API error (${err.message}); trying secondary source...`);
  }

  try {
    yesItems = await fetchYesSchedule(ch.yesId, 7);
  } catch (yesErr) {
    console.warn(`[Keshet 12] Secondary source error (${yesErr.message})`);
  }

  const cov = inspectCoverage(rawItems);
  const yesCov = inspectCoverage(yesItems);

  if (cov.count > 0 && cov.hasNow && cov.hoursAhead >= 12) {
    if (yesItems.length > 0) {
      rawItems = enrichIconsFromYes(rawItems, yesItems);
      source = 'mako+posters';
    }
  } else if (yesCov.count > 0) {
    if (yesCov.hasNow && yesCov.hoursAhead >= 12) {
      rawItems = yesItems;
      source = 'yes';
    } else {
      try {
        const fbItems = await fetchEpgshareChannel(ch.epgshareId);
        rawItems = mergeWithNowBridge(yesItems, fbItems);
        source = 'yes+epgshare01';
      } catch (fbErr) {
        rawItems = yesItems;
        source = 'yes';
      }
    }
  } else {
    try {
      const fbItems = await fetchEpgshareChannel(ch.epgshareId);
      const fbCov = inspectCoverage(fbItems);
      if (fbCov.count > cov.count || !cov.hasNow) {
        rawItems = fbItems;
        source = 'epgshare01';
      }
    } catch (fbErr) {
      console.warn(`[Keshet 12] Tertiary fallback error (${fbErr.message})`);
    }
  }

  const programmes = buildProgrammes(rawItems, ch, KESHET_OVERRIDES);
  const res = safeWriteChannelXml(OUTPUT_FILE, ch, programmes, 'Keshet 12 EPG Builder');
  if (res.written) {
    console.log(
      `[Keshet 12] Saved ${res.count} programmes via ${source} (now=${res.hasNow}, +${res.hoursAhead}h)`
    );
  }
}

buildGuide().catch((err) => {
  console.error(`[Keshet 12] Fatal: ${err.message}`);
  process.exitCode = 1;
});
