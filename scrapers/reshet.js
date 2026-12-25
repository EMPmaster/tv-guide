'use strict';

const path = require('path');
const {
  CHANNELS,
  fetchYesSchedule,
  fetchFreetvSchedule,
  fetchEpgshareChannel,
  mergeWithNowBridge,
  buildProgrammes,
  safeWriteChannelXml,
  inspectCoverage,
} = require('../lib/xmltv');

const OUTPUT_FILE = path.join(__dirname, '../xml/reshet.xml');

const RESHET_OVERRIDES = {
  'חדשות 13': 'News',
  'המהדורה המרכזית': 'News',
  'הצינור': 'News',
  'אזור בחירה': 'News',
  'שש עם': 'News',
  'לפני החדשות': 'News',
  'היום שהיה': 'News',
  'שישי עם אילה חסון': 'News',
  'המקור': 'News',
  'ווארט': 'Series',
  'אהבה חדשה': 'Series',
  'האח הגדול': 'Series',
  'הישרדות': 'Series',
};

async function buildGuide() {
  const ch = CHANNELS.reshet;
  let yesItems = [];
  let source = 'yes';

  try {
    yesItems = await fetchYesSchedule(ch.yesId, 7);
  } catch (err) {
    console.warn(`[Reshet 13] Primary source error (${err.message}); trying fallback...`);
  }

  let rawItems = yesItems;
  const cov = inspectCoverage(yesItems);
  if (cov.count === 0) {
    try {
      const ftItems = await fetchFreetvSchedule(ch.freetvId, 7);
      const ftCov = inspectCoverage(ftItems);
      if (ftCov.count > 0 && ftCov.hoursAhead >= 12) {
        rawItems = ftItems;
        source = 'freetv';
      }
    } catch (ftErr) {
      console.warn(`[Reshet 13] Secondary source error (${ftErr.message})`);
    }
    if (inspectCoverage(rawItems).count === 0) {
      try {
        rawItems = await fetchEpgshareChannel(ch.epgshareId);
        source = 'epgshare01';
      } catch (fbErr) {
        console.warn(`[Reshet 13] Fallback error (${fbErr.message})`);
      }
    }
  } else if (!cov.hasNow || cov.hoursAhead < 12) {
    try {
      const fbItems = await fetchEpgshareChannel(ch.epgshareId);
      rawItems = mergeWithNowBridge(yesItems, fbItems);
      source = 'yes+epgshare01';
    } catch (fbErr) {
      console.warn(`[Reshet 13] Midnight bridge fallback error (${fbErr.message})`);
    }
  }

  const programmes = buildProgrammes(rawItems, ch, RESHET_OVERRIDES);
  const res = safeWriteChannelXml(OUTPUT_FILE, ch, programmes, 'Reshet 13 EPG Builder');
  if (res.written) {
    console.log(
      `[Reshet 13] Saved ${res.count} programmes via ${source} (now=${res.hasNow}, +${res.hoursAhead}h)`
    );
  }
}

buildGuide().catch((err) => {
  console.error(`[Reshet 13] Fatal: ${err.message}`);
  process.exitCode = 1;
});
