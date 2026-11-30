#!/usr/bin/env node
// `pnpm eval:asr` — live versus batch transcription on the Mac (1.6).
//
// For each `name.wav` (16 kHz mono 16-bit) with a `name.txt` reference in the
// cases folder, it runs the real `notabene-speech` twice:
//   batch: `transcribe --file`, as *Transcribe* does;
//   live:  `live`, fed quarter-second frames as the app feeds them, paced in
//          real time (as in a lecture) or as fast as the helper takes them.
// and reports word error rate, real-time factor, and for live the delay from
// the end of a final's audio to its arrival. Nothing leaves the Mac.
//
//   pnpm eval:asr -- --cases ~/asr-cases --locale fr-FR [--pace realtime|fast]
//                    [--helper src-tauri/target/debug/notabene-speech]
//
// Results are printed and written to asr-eval/ (gitignored).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pcmFromWav, wordErrorRate } from './asr-wer/wer.mjs';

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((arg) => arg !== '--')
    .reduce(
      (pairs, arg, index, all) =>
        arg.startsWith('--') ? [...pairs, [arg.slice(2), all[index + 1]]] : pairs,
      [],
    ),
);
const cases = args.cases && resolve(args.cases.replace(/^~/, process.env.HOME ?? '~'));
const locale = args.locale ?? 'fr-FR';
const pace = args.pace ?? 'realtime';
const helper =
  args.helper ??
  [
    'src-tauri/target/release/notabene-speech',
    'src-tauri/target/debug/notabene-speech',
  ].find(existsSync);
if (!cases || !helper) {
  console.error(
    'usage: pnpm eval:asr -- --cases <folder of .wav + .txt> [--locale fr-FR] [--pace realtime|fast] [--helper <path>]',
  );
  process.exit(2);
}

const FRAME_BYTES = 8_000; // a quarter second, as the app sends

function lines(child, onLine) {
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line) {
        try {
          onLine(JSON.parse(line));
        } catch {
          // not JSON: ignore
        }
      }
    }
  });
}

function exited(child) {
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  return new Promise((resolveExit, reject) =>
    child.on('exit', (code) =>
      code === 0 ? resolveExit() : reject(new Error(`exit ${code}: ${stderr.trim()}`)),
    ),
  );
}

async function batch(wav) {
  const started = performance.now();
  const child = spawn(helper, ['transcribe', '--file', wav, '--locale', locale]);
  let result = null;
  lines(child, (value) => (result = value));
  await exited(child);
  return {
    text: (result?.segments ?? []).map((segment) => segment.text).join(' '),
    ms: performance.now() - started,
  };
}

async function live(pcm) {
  const started = performance.now();
  const child = spawn(helper, ['live', '--locale', locale]);
  const finals = [];
  let ready;
  const isReady = new Promise((resolveReady) => (ready = resolveReady));
  lines(child, (event) => {
    if (event.type === 'ready') ready();
    if (event.type === 'final') finals.push({ ...event, arrivedMs: performance.now() });
  });
  const done = exited(child);
  await isReady;
  const fedFrom = performance.now();
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const frame = pcm.subarray(offset, Math.min(pcm.length, offset + FRAME_BYTES));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(frame.length);
    if (!child.stdin.write(Buffer.concat([header, frame])))
      await new Promise((r) => child.stdin.once('drain', r));
    if (pace === 'realtime') {
      const due = fedFrom + ((offset + frame.length) / 32_000) * 1000;
      const wait = due - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  }
  child.stdin.end(Buffer.alloc(4));
  await done;
  // Delay to a final: when it arrived, against when its audio had been fed.
  const delays =
    pace === 'realtime'
      ? finals.map((final) => final.arrivedMs - (fedFrom + final.end * 1000))
      : [];
  delays.sort((a, b) => a - b);
  // What a student waits: from a final's first word to the final. A final can
  // hold a minute of speech, which the delay after its end does not show.
  const waits =
    pace === 'realtime'
      ? finals.map((final) => final.arrivedMs - (fedFrom + final.start * 1000))
      : [];
  waits.sort((a, b) => a - b);
  return {
    text: finals.map((final) => final.text).join(' '),
    ms: performance.now() - started,
    finals: finals.length,
    medianWaitMs: waits.length ? Math.round(waits[Math.floor(waits.length / 2)]) : null,
    maxWaitMs: waits.length ? Math.round(waits.at(-1)) : null,
    medianDelayMs: delays.length
      ? Math.round(delays[Math.floor(delays.length / 2)])
      : null,
    p90DelayMs: delays.length
      ? Math.round(delays[Math.floor(delays.length * 0.9)])
      : null,
  };
}

const results = [];
for (const file of readdirSync(cases)
  .filter((name) => name.endsWith('.wav'))
  .sort()) {
  const name = basename(file, '.wav');
  const wav = join(cases, file);
  const referencePath = join(cases, `${name}.txt`);
  if (!existsSync(referencePath)) {
    console.error(`skip ${name}: no ${name}.txt reference`);
    continue;
  }
  const reference = readFileSync(referencePath, 'utf8');
  const pcm = pcmFromWav(new Uint8Array(readFileSync(wav)));
  const audioMs = (pcm.length / 32_000) * 1000;
  const b = await batch(wav);
  const l = await live(pcm);
  const row = {
    name,
    audioS: Math.round(audioMs / 1000),
    batch: { wer: wordErrorRate(reference, b.text), rtf: b.ms / audioMs },
    live: {
      wer: wordErrorRate(reference, l.text),
      rtf: pace === 'fast' ? l.ms / audioMs : null,
      finals: l.finals,
      medianWaitMs: l.medianWaitMs,
      maxWaitMs: l.maxWaitMs,
      medianDelayMs: l.medianDelayMs,
      p90DelayMs: l.p90DelayMs,
    },
  };
  results.push(row);
  console.log(
    `${name.padEnd(24)} ${String(row.audioS).padStart(5)} s  batch WER ${(row.batch.wer * 100).toFixed(1)}% RTF ${row.batch.rtf.toFixed(3)}  ` +
      `live WER ${(row.live.wer * 100).toFixed(1)}%${row.live.rtf === null ? '' : ` RTF ${row.live.rtf.toFixed(3)}`}` +
      `${row.live.medianDelayMs === null ? '' : `  final delay median ${row.live.medianDelayMs} ms, p90 ${row.live.p90DelayMs} ms; wait from its first word median ${row.live.medianWaitMs} ms, max ${row.live.maxWaitMs} ms`}`,
  );
}
mkdirSync('asr-eval', { recursive: true });
const out = join(
  'asr-eval',
  `${locale}-${pace}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
);
writeFileSync(out, JSON.stringify({ locale, pace, helper, results }, null, 2));
console.log(`\nwritten to ${out}`);
