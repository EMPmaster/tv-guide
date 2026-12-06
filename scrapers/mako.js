'use strict';

const path = require('path');
const {
  CHANNELS,
  fetchWithRetry,
  fetchYesSchedule,
  fetchEpgshareChannel,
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

function enrichMissingIconsFromYes(items, yesItems) {
  if (!yesItems || yesItems.length === 0) return items;

  const byStart = new Map();
  const byTitle = new Map();
  for (const y of yesItems) {
    if (!y.iconUrl) continue;
    byStart.set(y.startMs, y.iconUrl);
    const key = normalizeTitleForMatch(y.rawTitle);
    if (key && !byTitle.has(key)) {
      byTitle.set(key, y.iconUrl);
    }
  }

  return items.map((it) => {
    if (it.iconUrl) return it;
    const exactTimeIcon = byStart.get(it.startMs);
    if (exactTimeIcon) return { ...it, iconUrl: exactTimeIcon };
    const titleIcon = byTitle.get(normalizeTitleForMatch(it.rawTitle));
    if (titleIcon) return { ...it, iconUrl: titleIcon };
    return it;
  });
}

async function buildGuide() {
  const ch = CHANNELS.mako;
  let rawItems = [];
  let source = 'mako';
  let yesItems = null;

  try {
    rawItems = await fetchMakoItems();
  } catch (err) {
    console.warn(`[Keshet 12] Mako API error (${err.message}); trying secondary source...`);
  }

  const cov = inspectCoverage(rawItems);
  const missingIcons = rawItems.some((it) => !it.iconUrl);

  if (cov.count === 0 || !cov.hasNow || cov.hoursAhead < 12 || missingIcons) {
    try {
      yesItems = await fetchYesSchedule(ch.yesId, 7);
    } catch (yesErr) {
      console.warn(`[Keshet 12] Secondary source error (${yesErr.message})`);
    }
  }

  if (cov.count > 0 && cov.hasNow && cov.hoursAhead >= 12) {
    if (missingIcons && yesItems) {
      rawItems = enrichMissingIconsFromYes(rawItems, yesItems);
    }
  } else if (yesItems && inspectCoverage(yesItems).count > cov.count) {
    rawItems = yesItems;
    source = 'yes';
  } else {
    try {
      const fbItems = await fetchEpgshareChannel(ch.epgshareId);
      const fbCov = inspectCoverage(fbItems);
      if (fbCov.count > inspectCoverage(rawItems).count || !inspectCoverage(rawItems).hasNow) {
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
