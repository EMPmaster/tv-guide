'use strict';

const fs = require('fs');
const path = require('path');

const XML_DIR = path.join(__dirname, 'xml');
const OUTPUT_FILE = path.join(__dirname, 'merged_guide.xml');
const CHANNEL_ORDER = ['kan.xml', 'mako.xml', 'reshet.xml'];

function parseXmltvUtcMs(ts) {
  const m = String(ts || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

function merge() {
  if (!fs.existsSync(XML_DIR)) {
    throw new Error('[Merge] xml/ directory does not exist.');
  }

  const present = new Set(fs.readdirSync(XML_DIR).filter((f) => f.endsWith('.xml')));
  const files = CHANNEL_ORDER.filter((f) => present.has(f));
  for (const extra of [...present].sort()) {
    if (!files.includes(extra)) files.push(extra);
  }

  if (files.length === 0) {
    throw new Error('[Merge] No XML files found in xml/.');
  }

  const channelBlocks = [];
  const programmeBlocks = [];
  const summary = [];
  const nowMs = Date.now();

  for (const file of files) {
    const content = fs.readFileSync(path.join(XML_DIR, file), 'utf-8');
    const chMatches = content.match(/<channel\b[\s\S]*?<\/channel>/g) || [];
    const progMatches = content.match(/<programme\b[\s\S]*?<\/programme>/g) || [];

    for (const block of chMatches) {
      channelBlocks.push('  ' + block.trim());
    }

    let withIcon = 0;
    let withDesc = 0;
    let hasNow = false;
    let maxEndMs = 0;

    for (const block of progMatches) {
      programmeBlocks.push('  ' + block.trim());
      if (/<icon\b/.test(block)) withIcon++;
      if (/<desc\b/.test(block)) withDesc++;
      const sm = block.match(/start="([^"]+)"/);
      const em = block.match(/stop="([^"]+)"/);
      if (sm && em) {
        const s = parseXmltvUtcMs(sm[1]);
        const e = parseXmltvUtcMs(em[1]);
        if (s <= nowMs && nowMs < e) hasNow = true;
        if (e > maxEndMs) maxEndMs = e;
      }
    }

    const hrsAhead = maxEndMs > nowMs ? Math.round(((maxEndMs - nowMs) / 3600000) * 10) / 10 : 0;
    summary.push(`${file}: progs=${progMatches.length}, icons=${withIcon}, descs=${withDesc}, now=${hasNow}, +${hrsAhead}h`);
  }

  if (channelBlocks.length === 0 || programmeBlocks.length === 0) {
    throw new Error('[Merge] Refusing to write empty merged_guide.xml.');
  }

  // XMLTV DTD requires all <channel> elements before any <programme> element.
  const combined = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tv generator-info-name="Israeli XMLTV Guide">',
    ...channelBlocks,
    ...programmeBlocks,
    '</tv>',
    '',
  ].join('\n');

  const tmp = `${OUTPUT_FILE}.tmp`;
  fs.writeFileSync(tmp, combined, 'utf-8');
  fs.renameSync(tmp, OUTPUT_FILE);

  console.log(`[Merge] Wrote ${OUTPUT_FILE} (${channelBlocks.length} channels, ${programmeBlocks.length} programmes)`);
  for (const line of summary) {
    console.log(`[Merge]   ${line}`);
  }
}

merge();
