'use strict';

const path = require('path');
const {
  CHANNELS,
  fetchYesSchedule,
  fetchEpgshareChannel,
  buildProgrammes,
  safeWriteChannelXml,
  inspectCoverage,
} = require('../lib/xmltv');

const OUTPUT_FILE = path.join(__dirname, '../xml/kan.xml');

const KAN_OVERRIDES = {
  'חדשות הערב': 'News',
  'מהדורה מרכזית': 'News',
  'חדשות הלילה': 'News',
  'שבע עם': 'News',
  'גליק ותמר': 'News',
  'מהצד השני': 'News',
  'משחקי הכיס': 'News',
  'העולם היום': 'News',
  'זמן אמת': 'News',
  'כאן 11': 'Series',
};

async function buildGuide() {
  const ch = CHANNELS.kan;
  let rawItems = [];
  let source = 'yes';

  try {
    rawItems = await fetchYesSchedule(ch.yesId, 7);
  } catch (err) {
    console.warn(`[Kan 11] Primary source error (${err.message}); trying fallback...`);
  }

  const cov = inspectCoverage(rawItems);
  if (cov.count === 0 || !cov.hasNow || cov.hoursAhead < 12) {
    try {
      const fbItems = await fetchEpgshareChannel(ch.epgshareId);
      const fbCov = inspectCoverage(fbItems);
      if (fbCov.count > cov.count || (!cov.hasNow && fbCov.hasNow)) {
        rawItems = fbItems;
        source = 'epgshare01';
      }
    } catch (fbErr) {
      console.warn(`[Kan 11] Fallback error (${fbErr.message})`);
    }
  }

  const programmes = buildProgrammes(rawItems, ch, KAN_OVERRIDES);
  const res = safeWriteChannelXml(OUTPUT_FILE, ch, programmes, 'Kan 11 EPG Builder');
  if (res.written) {
    console.log(
      `[Kan 11] Saved ${res.count} programmes via ${source} (now=${res.hasNow}, +${res.hoursAhead}h)`
    );
  }
}

buildGuide().catch((err) => {
  console.error(`[Kan 11] Fatal: ${err.message}`);
  process.exitCode = 1;
});
