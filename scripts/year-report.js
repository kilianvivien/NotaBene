// Run in the release webview's inspector on a disposable year fixture.
// Use separate sessions for each fixture and typing workload. This reads the
// current timeline only and never prints ids, search text or other payloads.
(() => {
  const entries = performance.getEntriesByType('measure');
  const rows = [];
  function row(name, label = name, matches = () => true) {
    const times = entries
      .filter((entry) => entry.name === 'notabene-' + name && matches(entry.detail))
      .map((entry) => entry.duration)
      .sort((a, b) => a - b);
    const percentile = (fraction) =>
      times.length
        ? Number(times[Math.ceil(times.length * fraction) - 1].toFixed(2))
        : null;
    rows.push({
      measurement: label,
      samples: times.length,
      medianMs: percentile(0.5),
      p95Ms: percentile(0.95),
    });
  }

  for (const entry of entries.filter((e) => e.name === 'notabene-startup')) {
    // One per launch. The total counts from the program's own start.
    const total = entry.detail?.totalMs;
    rows.push({
      measurement: 'Launch, program start to lists read',
      samples: total === undefined ? 0 : 1,
      medianMs: total === undefined ? null : Number(total.toFixed(2)),
      p95Ms: null,
    });
  }
  row('startup', 'Launch, webview navigation to lists read');
  row('restore-paint', 'Webview navigation to restored editor');
  row('note-paint', 'Switch to 4,000 words', (d) => d?.noteId === 'year-1');
  row('note-images', 'Load 20 images', (d) => d?.images === 20);
  row('search-paint', 'Search to list paint');
  for (const route of ['held', 'native']) {
    row(
      'mcp-write-paint',
      'MCP title edit to paint, 4,000 words, ' + route,
      (d) => d?.route === route,
    );
  }
  row('keystroke-paint');
  row('editor-autosave');
  row('graph-settled', 'Graph layout, 1,500 notes', (d) => d?.notes === 1500);
  row('recording-first-sound');
  row('recording-seek');
  row('pdf-first-page');
  row('vocabulary-harvest');
  row('source-import', 'Import 500 notes', (d) => d?.notes === 500);
  for (const format of ['pdf', 'docx']) {
    row('export', 'Export ' + format, (d) => d?.format === format);
  }
  row('backup-write');
  row('backup-restore');
  console.table(rows);
})();
